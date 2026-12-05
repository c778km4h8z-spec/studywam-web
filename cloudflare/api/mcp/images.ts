import { z } from "zod";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import type { CloudflareEnv } from "../types.ts";
import { boundedBytes, conversationAccess, createConversationHandler } from "../handlers/conversations.ts";
import { contentHash, MAX_CONVERSATION_IMAGE_BYTES, type ConversationAsset } from "../../../shared/conversationCloud.ts";
import { reject } from "../feature-http.ts";

export const MAX_TURN_IMAGES = 4;
export const MAX_IMAGE_BATCH_BYTES = MAX_CONVERSATION_IMAGE_BYTES;
export const fileSchema = z.object({
  download_url: z.string().url().max(8192),
  file_id: z.string().min(1).max(256),
  mime_type: z.string().max(128).optional(),
  file_name: z.string().max(512).optional(),
}).strict();
export type ImageFile = z.infer<typeof fileSchema>;
export type ImageContent = { type: "image"; data: string; mimeType: string };
export interface ImageStore {
  assertWritable(): Promise<void>;
  put(hash: string, bytes: Uint8Array, type: string): Promise<void>;
  get(asset: ConversationAsset): Promise<Uint8Array>;
}
function fail(reason: string): never { return reject(400, reason, reason); }

/** Only the host's attachment CDN is accepted; no caller-selected arbitrary URL or redirects. */
export function attachmentUrl(raw: string): URL {
  const url = new URL(raw);
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash
    || !(url.hostname === "files.oaiusercontent.com" || url.hostname.endsWith(".oaiusercontent.com"))) fail("invalid_image_download_url");
  return url;
}
export function validateImage(bytes: Uint8Array, declaredType: string): string {
  const is = (...prefix: number[]) => prefix.every((v, i) => bytes[i] === v);
  const ascii = (start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end));
  const type = bytes.length >= 24 && is(137,80,78,71,13,10,26,10) && ascii(12,16) === "IHDR" ? "image/png"
    : bytes.length >= 4 && is(255,216,255) ? "image/jpeg"
    : bytes.length >= 16 && ascii(0,4) === "RIFF" && ascii(8,12) === "WEBP" && ["VP8 ","VP8L","VP8X"].includes(ascii(12,16)) ? "image/webp" : "";
  if (!type || type !== declaredType.toLowerCase().split(";")[0].trim()) fail("invalid_image_mime");
  return type;
}
export async function downloadImage(file: ImageFile, remaining: number, fetcher: typeof fetch = fetch) {
  const url = attachmentUrl(file.download_url);
  const response = await fetcher(url, { redirect: "manual", signal: AbortSignal.timeout(15000) });
  if (!response.ok || response.status !== 200) {
    await response.body?.cancel();
    fail("image_download_failed");
  }
  const bytes = await boundedBytes(new Request("https://image.invalid", { method: "POST", headers: response.headers, body: response.body, duplex: "half" } as RequestInit), Math.min(remaining, MAX_CONVERSATION_IMAGE_BYTES));
  const type = validateImage(bytes, response.headers.get("content-type") || "");
  if (file.mime_type && file.mime_type.toLowerCase() !== type) fail("invalid_image_mime");
  return { bytes, type, hash: await contentHash(bytes) };
}
export function imageContent(bytes: Uint8Array, mimeType: string): ImageContent {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return { type: "image", data: btoa(binary), mimeType };
}
/** Reuse the same authenticated P4 handler and account-derived R2 keys as the website. */
export function p4ImageStore(client: SupabaseClient, user: User, env: CloudflareEnv): ImageStore {
  const handler = createConversationHandler({ getClient: () => client, requireUser: async () => user });
  return {
    async assertWritable() {
      const access = await conversationAccess(client, user.id);
      if (!access.writable || !access.images) reject(403, "conversation_image_plan_required", "conversation_image_plan_required");
    },
    async put(hash, bytes, type) {
      const response = await handler(new Request(`https://internal.invalid/api/conversations?asset=${hash}`, { method: "PUT", headers: { "Content-Type": type }, body: bytes as BodyInit }), env);
      if (!response.ok) { const error = await response.json() as { reason?: string }; reject(response.status, error.reason || "image_save_failed", "image_save_failed"); }
    },
    async get(asset) {
      const response = await handler(new Request(`https://internal.invalid/api/conversations?asset=${asset.hash}`), env);
      if (!response.ok) reject(response.status, "conversation_image_missing", "conversation_image_missing");
      const bytes = await boundedBytes(new Request("https://image.invalid", { method: "POST", body: response.body, duplex: "half" } as RequestInit), asset.size);
      if (bytes.length !== asset.size || await contentHash(bytes) !== asset.hash) reject(503, "asset_hash_mismatch", "asset_hash_mismatch");
      validateImage(bytes, asset.type);
      if (response.headers.get("content-type") !== asset.type) fail("invalid_image_mime");
      return bytes;
    },
  };
}
