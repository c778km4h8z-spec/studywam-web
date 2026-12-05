import type { SupabaseClient, User } from "@supabase/supabase-js";
import type { CloudflareEnv } from "../types.ts";
import type { CloudflareR2BucketBinding } from "../types.ts";
import { methodNotAllowed } from "../responses.ts";
import { isAllFreeProductMode } from "../../../shared/productMode.ts";
import { checked, parseBody, reject, reply, featureErrorResponse } from "../feature-http.ts";
import { readProductMode } from "../../../cloudflare/compat/_lib/product-mode.ts";
import {
  createWorkerSupabaseClient,
  requireVerifiedUser,
} from "../supabase.ts";
import {
  MAX_WRONG_BOOK_CLOUD_IMAGE_BYTES,
  removeWrongBookEntryImages,
  WRONG_BOOK_IMAGE_BUCKET,
  wrongBookImagePath,
} from "../storage/wrong-book-image-storage.ts";
import { putPrivateR2Object, r2WriteFailed } from "../storage/r2.ts";
import { loadEffectiveEntitlement } from "../../../cloudflare/compat/_lib/effective-entitlement.ts";

import { cloudServerCopy } from "../../../shared/copy/serverCloud.ts";
export { MAX_WRONG_BOOK_CLOUD_IMAGE_BYTES, WRONG_BOOK_IMAGE_BUCKET, wrongBookImagePath };
const IMAGE_DATA_URL = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/;
const MAX_DOWNLOAD_IMAGES = 4;
// 恢复图片改为签发短时效签名 URL，由浏览器直连 Storage 取字节。
// 之前是函数把图片 base64 进 JSON：单张上限 900KB，base64 后约 1.2MB，
// 4 张就逼近 Netlify 6MB 的同步响应上限，存了大图的账号会直接 502。
const SIGNED_URL_TTL_SECONDS = 300;

// content-length 可以缺失或不实，所以按块读取，超过上限立即取消并返回 413，
// 不会先把整个请求体缓冲进内存再检查大小。
async function readBoundedBody(request: Request, limit: number): Promise<Uint8Array> {
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      try { await reader.cancel(); } catch { /* 已经决定拒绝，取消失败不影响结果 */ }
      reject(413, "image_too_large", cloudServerCopy.imageStillTooLarge);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function objectId(value: unknown, label: string) {
  const id = typeof value === "string" ? value.trim() : "";
  if (!SAFE_ID.test(id)) reject(400, "invalid_image_identity", cloudServerCopy.fieldInvalid(label));
  return id;
}

async function requireImageCloudAccess(
  client: ReturnType<typeof createWorkerSupabaseClient>,
  userId: string,
  now: Date,
  getMode: typeof readProductMode,
) {
  if (isAllFreeProductMode(await getMode(client))) return;
  const [admin, resolved] = await Promise.all([
    client.from("admin_users").select("user_id").eq("user_id", userId).maybeSingle(),
    loadEffectiveEntitlement(client, userId, { now }),
  ]);
  if (admin.error) throw admin.error;
  if (admin.data || resolved.row?.unlocked === true) return;
  if (!resolved.row || !resolved.canStoreWrongBookImages) {
    reject(
      403,
      "wrong_book_image_cloud_plan_required",
      cloudServerCopy.imageCloudPlan,
    );
  }
}

// Match Buffer's existing permissive base64 decoding before byte-size validation.
function imageBytes(base64: string): Uint8Array {
  let raw = base64.split("=")[0];
  if (raw.length % 4 === 1) raw = raw.slice(0, -1);
  const decoded = atob(raw.padEnd(Math.ceil(raw.length / 4) * 4, "="));
  return Uint8Array.from(decoded, (character) => character.charCodeAt(0));
}
async function uploadOperationKey(userId: string, entryId: string, imageId: string, bytes: Uint8Array) {
  const prefix = new TextEncoder().encode(`${userId}:${entryId}:${imageId}:`);
  const input = new Uint8Array(prefix.length + bytes.length);
  input.set(prefix); input.set(bytes, prefix.length);
  const digest = await crypto.subtle.digest("SHA-256", input);
  return `wrong-book:${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}
export interface WrongBookImageOptions {
  getClient?: (env: CloudflareEnv) => SupabaseClient;
  requireUser?: (request: Request, client: SupabaseClient) => Promise<User>;
  getMode?: typeof readProductMode;
  now?: () => Date;
  getR2?: (env: CloudflareEnv) => CloudflareR2BucketBinding | undefined;
}
export function createWrongBookImageHandler(options: WrongBookImageOptions = {}) {
  const getClient = options.getClient || createWorkerSupabaseClient;
  const requireUser = options.requireUser || requireVerifiedUser;
  const getMode = options.getMode || readProductMode;
  const now = options.now || (() => new Date());
  const getR2 = options.getR2 || ((env: CloudflareEnv) => env.R2_WRONG_BOOK_IMAGES);
  return async (request: Request, env: CloudflareEnv): Promise<Response> => {
    if (!["GET", "POST", "PUT"].includes(request.method)) {
      return methodNotAllowed(["GET", "POST", "PUT"]);
    }
    try {
    const url = new URL(request.url);
    const r2 = getR2(env);
    const client = getClient(env);
    const user = await requireUser(request, client, env);
    if (request.method === "GET") {
      const entryId = objectId(url.searchParams.get("entryId"), cloudServerCopy.entryIdLabel);
      const imageId = objectId(url.searchParams.get("imageId"), cloudServerCopy.imageIdLabel);
      await requireImageCloudAccess(client, user.id, now(), getMode);
      const objectPath = wrongBookImagePath(user.id, entryId, imageId);
      try {
        const object = r2 ? await r2.get(objectPath) : null;
        if (object) {
          return new Response(object.body, {
            status: 200,
            headers: {
              "Content-Type": object.httpMetadata?.contentType || "image/jpeg",
              "Cache-Control": "private, no-store",
              ...(object.etag ? { ETag: object.etag } : {}),
            },
          });
        }
      } catch {
        // R2 reads intentionally fall back to the historical private provider.
      }
      const signedResult = await client.storage
        .from(WRONG_BOOK_IMAGE_BUCKET)
        .createSignedUrl(objectPath, SIGNED_URL_TTL_SECONDS);
      if (signedResult.error || !signedResult.data?.signedUrl) {
        throw signedResult.error || new Error("wrong_book_image_not_found");
      }
      return Response.redirect(signedResult.data.signedUrl, 302);
    }

    const binaryUpload = request.method === "PUT";
    const body = binaryUpload ? {} : await parseBody(request);
    const entryId = objectId(
      binaryUpload ? url.searchParams.get("entryId") : body.entryId,
      cloudServerCopy.entryIdLabel,
    );

    // 删除自己的云端图片不要求仍持有套餐，避免到期或降级后留下无法清理的数据。
    if (body.action === "deleteEntry") {
      const deleted = await removeWrongBookEntryImages(client, user.id, entryId, r2);
      return reply(200, { ok: true, deleted });
    }

    if (!binaryUpload && body.action !== "upload" && body.action !== "download") {
      reject(400, "unknown_action", cloudServerCopy.imageActionInvalid);
    }
    await requireImageCloudAccess(client, user.id, now(), getMode);

    if (binaryUpload || body.action === "upload") {
      const imageId = objectId(
        binaryUpload ? url.searchParams.get("imageId") : body.imageId,
        cloudServerCopy.imageIdLabel,
      );
      let bytes: Uint8Array;
      if (binaryUpload) {
        const contentType = String(request.headers.get("content-type") || "")
          .split(";", 1)[0].trim().toLowerCase();
        if (contentType !== "image/jpeg") {
          reject(400, "invalid_image", cloudServerCopy.jpegOnly);
        }
        const declaredLength = Number(request.headers.get("content-length") || "");
        if (Number.isFinite(declaredLength) && declaredLength > MAX_WRONG_BOOK_CLOUD_IMAGE_BYTES) {
          reject(413, "image_too_large", cloudServerCopy.imageStillTooLarge);
        }
        bytes = await readBoundedBody(request, MAX_WRONG_BOOK_CLOUD_IMAGE_BYTES);
      } else {
        const match = IMAGE_DATA_URL.exec(String(body.dataUrl || ""));
        if (!match) reject(400, "invalid_image", cloudServerCopy.jpegOnly);
        bytes = imageBytes(match[1]);
      }
      if (!bytes.length || bytes.length > MAX_WRONG_BOOK_CLOUD_IMAGE_BYTES) {
        reject(413, "image_too_large", cloudServerCopy.imageStillTooLarge);
      }
      const objectPath = wrongBookImagePath(user.id, entryId, imageId);
      const operationKey = await uploadOperationKey(user.id, entryId, imageId, bytes);
      const reserved = checked<any>(await client.rpc("reserve_wrong_book_image_upload", {
        p_user_id: user.id,
        p_entry_id: entryId,
        p_image_id: imageId,
        p_object_path: objectPath,
        p_byte_size: bytes.length,
        p_reservation_key: operationKey,
      }));
      const reservation = Array.isArray(reserved) ? reserved[0] : reserved;
      if (!reservation?.ok) {
        if (reservation?.reason === "entry_limit") {
          reject(409, "wrong_book_image_entry_limit", cloudServerCopy.imageEntryLimit);
        }
        if (reservation?.reason === "byte_limit") {
          reject(413, "wrong_book_image_byte_limit", cloudServerCopy.imageSpaceLimit);
        }
        reject(403, "wrong_book_image_cloud_plan_required", cloudServerCopy.imageCloudPlan);
      }
      if (reservation.status === "ready") {
        try {
          if (r2 && await r2.head(objectPath)) {
            return reply(200, { ok: true, imageId });
          }
        } catch {
          // A failed HEAD is not proof that the object exists. Re-putting the
          // canonical key is idempotent and repairs stale ready metadata.
        }
        console.warn(JSON.stringify({
          message: "wrong-book ready metadata has no confirmed R2 object",
          reason: "wrong_book_r2_ready_object_unconfirmed",
        }));
      }
      try {
        if (!r2) throw new Error("r2_binding_missing");
        await putPrivateR2Object(r2, objectPath, bytes, {
          accountId: user.id,
          contentType: "image/jpeg",
          cacheControl: "private, max-age=31536000",
          kind: "wrong-book-image",
        });
      } catch (error) {
        if (reservation.status !== "ready") {
          try {
            await client.rpc("rollback_wrong_book_image_upload", {
              p_user_id: user.id,
              p_reservation_key: operationKey,
            });
          } catch (rollbackError) {
            console.error(JSON.stringify({
              message: "wrong-book image reservation rollback failed",
              reason: "wrong_book_image_reservation_rollback_failed",
              cause: rollbackError instanceof Error ? rollbackError.name : "unknown",
            }));
          }
        }
        throw r2WriteFailed("wrong-book-image", error);
      }
      if (reservation.status === "ready") return reply(200, { ok: true, imageId });
      const finalized = await client.rpc("finalize_wrong_book_image_upload", {
        p_user_id: user.id,
        p_reservation_key: operationKey,
      });
      if (finalized.error) {
        // R2 already contains the uploaded bytes. Keep the reservation for an
        // idempotent retry; deleting this canonical key can destroy a replacement.
        throw finalized.error;
      }
      if (finalized.data !== true) {
        // 返回 false 表示没有找到 pending 行：并发的同一请求可能已经完成 finalize，
        // 或预留已被回滚 / 删除。此时 R2 对象可能正被另一个成功请求引用，所以不删，
        // 也不回滚；只告诉客户端这次无法确认，让它稍后重试（重试是幂等的）。
        reject(503, "wrong_book_image_unconfirmed", cloudServerCopy.fileStoreUnavailable);
      }
      return reply(200, { ok: true, imageId });
    }

    if (!Array.isArray(body.imageIds) || body.imageIds.length > MAX_DOWNLOAD_IMAGES) {
      reject(400, "invalid_image_identity", cloudServerCopy.maxRestoreImages(MAX_DOWNLOAD_IMAGES));
    }
    const imageIds: string[] = body.imageIds.map((value: unknown) => objectId(value, cloudServerCopy.imageIdLabel));
    const paths: string[] = imageIds.map((imageId: string) =>
      wrongBookImagePath(user.id, entryId, imageId),
    );
    const r2Urls = await Promise.all(paths.map(async (path, index) => {
      if (!r2) return null;
      try {
        return await r2.head(path)
          ? `${url.pathname}?${new URLSearchParams({ entryId, imageId: imageIds[index] })}`
          : null;
      } catch {
        return null;
      }
    }));
    const signedByIndex = new Map<number, string>();
    const missing = paths
      .map((path, index) => ({ path, index }))
      .filter(({ index }) => !r2Urls[index]);
    if (missing.length) {
      const signedResult = await client.storage
        .from(WRONG_BOOK_IMAGE_BUCKET)
        .createSignedUrls(missing.map(({ path }) => path), SIGNED_URL_TTL_SECONDS);
      if (signedResult.error) throw signedResult.error;
      for (const [offset, item] of (signedResult.data || []).entries()) {
        if (item && !item.error && item.signedUrl) {
          signedByIndex.set(missing[offset].index, item.signedUrl);
        }
      }
    }
    // 返回顺序与传入路径一一对应。云端缺某张图（换设备前没同步、或已被清理）
    // 时跳过这一张，不要让整次恢复失败——其余能恢复的仍然要恢复。
    const images = imageIds.flatMap((imageId: string, index: number) => {
      const imageUrl = r2Urls[index] || signedByIndex.get(index);
      return !imageUrl
        ? []
        : [{ imageId, url: imageUrl }];
    });
    return reply(200, { ok: true, images, expiresIn: SIGNED_URL_TTL_SECONDS });
    } catch (error) { return featureErrorResponse(error); }
  };
}

export const handleWrongBookImageRequest = createWrongBookImageHandler();
