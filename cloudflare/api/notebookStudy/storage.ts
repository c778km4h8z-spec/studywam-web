import type { CloudflareR2BucketBinding } from "../types.ts";
import { reject } from "../feature-http.ts";
import { notebookMaterialsServerCopy as copy } from "../../../shared/copy/notebookMaterials.ts";
import { materialHashPattern } from "../../../shared/notebookMaterials.ts";
import { NOTEBOOK_STUDY_LIMITS } from "../../../shared/notebookStudyLimits.ts";

declare const FixedLengthStream: { new(length: number): TransformStream<Uint8Array, Uint8Array> };

export function materialPrefix(userId: string, materialId: string): string { return `${userId}/materials/${materialId}/`; }
export function materialObjectKey(userId: string, materialId: string, part: string, hash: string): string {
  return `${materialPrefix(userId, materialId)}${part}/${hash}`;
}

export async function materialObjectConfirmed(bucket: CloudflareR2BucketBinding, key: string,
  { byteSize, sha256, userId, contentType }: { byteSize: number; sha256: string; userId: string; contentType: string }): Promise<boolean> {
  const head = await bucket.head(key);
  const checksum = head?.checksums?.sha256;
  const hash = checksum ? Array.from(new Uint8Array(checksum), n => n.toString(16).padStart(2, "0")).join("") : "";
  return Boolean(head && head.size === byteSize && hash === sha256 && head.customMetadata?.account_id === userId
    && head.httpMetadata?.contentType === contentType);
}

/** R2 verifies SHA-256 while consuming the bounded stream; no full PDF buffer. */
export async function confirmedMaterialPut(bucket: CloudflareR2BucketBinding, key: string, body: ReadableStream<Uint8Array>,
  { byteSize, sha256, userId, contentType, deadlineMs = NOTEBOOK_STUDY_LIMITS.materialUploadDeadlineMs }: { byteSize: number; sha256: string; userId: string; contentType: string; deadlineMs?: number }): Promise<void> {
  if (!materialHashPattern.test(sha256) || !Number.isSafeInteger(byteSize) || byteSize < 1) reject(400, "invalid_material", copy.invalid);
  let size = 0;
  const fixed = new FixedLengthStream(byteSize);
  const reader = body.getReader(), writer = fixed.writable.getWriter();
  let stopped = false;
  let cancellation: Promise<PromiseSettledResult<unknown>[]> | undefined;
  const cancelTransfer = (cause: unknown) => {
    if (cancellation) return cancellation;
    stopped = true;
    return cancellation = Promise.allSettled([reader.cancel(cause), writer.abort(cause)]);
  };
  const transfer = (async () => {
    try {
      while (true) {
        const chunk = await reader.read();
        if (stopped) throw new Error("material_upload_canceled");
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > byteSize) reject(413, "material_too_large", copy.tooLarge);
        await writer.write(chunk.value);
      }
      if (size !== byteSize) reject(400, "material_size_mismatch", copy.hashMismatch);
      await writer.close();
    } catch (cause) {
      // Start cancellation while these locks are still held. Released readers and
      // writers cannot cancel a source or sink after a validation failure.
      void cancelTransfer(cause);
      throw cause;
    } finally { reader.releaseLock(); writer.releaseLock(); }
  })();
  const upload = Promise.resolve().then(() => bucket.put(key, fixed.readable, {
    sha256,
    httpMetadata: { contentType, cacheControl: "private, no-store" },
    customMetadata: { account_id: userId, sha256 },
  }));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_, rejectTimeout) => {
    timer = setTimeout(() => {
      const cause = Object.assign(new Error(copy.unconfirmed), { statusCode: 503, reason: "material_upload_timed_out" });
      rejectTimeout(cause);
      void cancelTransfer(cause);
    }, Math.max(1, Math.min(deadlineMs, NOTEBOOK_STUDY_LIMITS.materialUploadDeadlineMs)));
  });
  // Promise handlers remain attached after a timeout. Never block the response on an
  // unconfirmed provider promise, and never release its counted reservation here.
  const confirmed = (async () => {
    const [, result] = await Promise.all([transfer, upload]);
    if (!result || !await materialObjectConfirmed(bucket, key, { byteSize, sha256, userId, contentType })) reject(503, "material_storage_unconfirmed", copy.unconfirmed);
  })();
  try {
    await Promise.race([confirmed, timedOut]);
  } catch (cause) {
    // Give body cancellation a bounded acknowledgement window. The provider PUT
    // is deliberately excluded because its outcome can remain unknown forever.
    let cleanupTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([cancelTransfer(cause), new Promise<void>(resolve => {
        cleanupTimer = setTimeout(resolve, NOTEBOOK_STUDY_LIMITS.materialUploadAbortDeadlineMs);
      })]);
    } finally { clearTimeout(cleanupTimer); }
    if ((cause as { statusCode?: number }).statusCode) throw cause;
    reject(503, "material_storage_unconfirmed", copy.unconfirmed);
  } finally {
    clearTimeout(timer);
  }
}

export async function boundedMaterialJson(request: Request, limit: number): Promise<unknown> {
  if (Number(request.headers.get("content-length")) > limit) reject(413, "material_too_large", copy.tooLarge);
  const reader = request.body?.getReader();
  if (!reader) reject(400, "invalid_material", copy.invalid);
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > limit) { await reader.cancel(); reject(413, "material_too_large", copy.tooLarge); }
      chunks.push(decoder.decode(part.value, { stream: true }));
    }
    chunks.push(decoder.decode());
  } finally { reader.releaseLock(); }
  try { return JSON.parse(chunks.join("")); } catch { return reject(400, "invalid_material", copy.invalid); }
}
