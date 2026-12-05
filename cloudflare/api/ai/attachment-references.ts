import type { SupabaseClient } from "@supabase/supabase-js";
import type { CloudflareEnv } from "../types.ts";
import { boundedBytes, conversationAccess } from "../handlers/conversations.ts";
import { contentHash, hashPattern } from "../../../shared/conversationCloud.ts";
import { timedStudyStage } from "../../../cloudflare/compat/_lib/study-timing.ts";

import { usageServerCopy } from "../../../shared/copy/serverUsage.ts";
function fail(statusCode: number, reason: string, message: string): never {
  throw Object.assign(new Error(message), { statusCode, reason });
}
const MAX_PAYLOAD_BYTES = 5_500_000;
const allowedTypes = new Set(["image/jpeg", "image/png", "image/webp"]);

/** StudyWAM content-addressed IDs are NOT provider file_id values. */
export async function resolveAttachmentReferences(messages: unknown, ownerId: string, client: SupabaseClient, env: CloudflareEnv,
  access = conversationAccess,
): Promise<unknown> {
  if (!Array.isArray(messages)) return messages; // Normal message validation follows.
  const refs = messages.flatMap(m => Array.isArray(m?.content) ? m.content : [])
    .filter(b => b?.type === "image" && b.source?.type === "study_attachment");
  if (!refs.length) return messages;
  if (env.STUDY_IMAGE_REUSE_ENABLED !== "1") fail(409, "image_reference_disabled", usageServerCopy.imageRefDisabled);
  const entitlement = await timedStudyStage("image_reference_access", () => access(client, ownerId));
  if (!entitlement.images) fail(403, "image_reference_plan_required", usageServerCopy.imageRefPlan);
  const bucket = env.R2_CONVERSATIONS;
  if (!bucket) fail(503, "image_reference_unavailable", usageServerCopy.imageStoreUnavailable);
  let expandedSize = new TextEncoder().encode(JSON.stringify(messages)).byteLength;
  const cache = new Map<string, { type: string; size: number; data: string }>();
  const output = [];
  for (const message of messages) {
    if (!Array.isArray(message?.content)) { output.push(message); continue; }
    const content = [];
    for (const block of message.content) {
      const source = block?.source;
      if (block?.type !== "image" || source?.type !== "study_attachment") { content.push(block); continue; }
      if (!hashPattern.test(source.attachmentId) || !allowedTypes.has(source.media_type)
        || !Number.isSafeInteger(source.size) || source.size <= 0) fail(400, "image_reference_invalid", usageServerCopy.imageRefInvalid);
      // Count repeated references too: the provider still receives every image
      // occurrence in its original position. Reuse does not waive image tokens.
      expandedSize += 4 * Math.ceil(source.size / 3);
      if (expandedSize > MAX_PAYLOAD_BYTES) fail(413, "study_image_payload_too_large", usageServerCopy.imageRefTooMany);
      let asset = cache.get(source.attachmentId);
      if (!asset) {
        asset = await timedStudyStage("image_reference_read", async () => {
          const key = `${ownerId}/images/${source.attachmentId}`;
          const object = await bucket.get(key);
          if (!object) fail(404, "image_reference_missing", usageServerCopy.imageRefMissing);
          if (object.customMetadata?.account_id !== ownerId || object.customMetadata?.sha256 !== source.attachmentId
            || object.httpMetadata?.contentType !== source.media_type || object.size !== source.size) {
            fail(409, "image_reference_mismatch", usageServerCopy.imageRefOwner);
          }
          const bytes = await boundedBytes(new Request("https://private-storage.invalid", {
            method: "POST", body: object.body, duplex: "half",
          } as RequestInit), source.size);
          if (bytes.length !== source.size || await contentHash(bytes) !== source.attachmentId) {
            fail(409, "image_reference_mismatch", usageServerCopy.imageRefContent);
          }
          return { type: source.media_type, size: source.size, data: Buffer.from(bytes).toString("base64") };
        });
        cache.set(source.attachmentId, asset);
      }
      if (asset.type !== source.media_type || asset.size !== source.size) fail(409, "image_reference_mismatch", usageServerCopy.imageRefVersion);
      content.push({ type: "image", source: { type: "base64", media_type: asset.type, data: asset.data } });
    }
    output.push({ ...message, content });
  }
  return output;
}
