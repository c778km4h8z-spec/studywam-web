import type { SupabaseClient } from "@supabase/supabase-js";
import type { CloudflareEnv, CloudflareR2BucketBinding, CloudflareR2Object } from "../types.ts";
import { accountCanUploadImages } from "../handlers/multiplayer-rooms.ts";
import { contentHash } from "../../../shared/conversationCloud.ts";
import { STUDY_DRAFT_MAX_BYTES, STUDY_DRAFT_TTL_MS, STUDY_DRAFT_TYPES, studyDraftId, validStudyDraftSource, type StudyDraftSource } from "../../../shared/studyImageDraft.ts";
import { studyImageDraftCopy as copy } from "../../../shared/copy/studyImageDraft.ts";
import { reject, reply } from "../feature-http.ts";
const PREFIX = "_study-image-draft-expiry/";
const keyFor = (owner: string, id: string) => `${owner}/study-image-drafts/${id}`;
const markerFor = (expiry: string, owner: string, id: string) => `${PREFIX}${expiry}/${owner}/${id}`;
async function bytesFrom(request: Request, limit: number): Promise<Uint8Array> {
  if (Number(request.headers.get("content-length")) > limit) reject(413, "study_draft_too_large", copy.tooLarge);
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    while (true) {
      const part = await reader.read(); if (part.done) break;
      size += part.value.length;
      if (size > limit) { await reader.cancel(); reject(413, "study_draft_too_large", copy.tooLarge); }
      chunks.push(part.value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return bytes;
}
function matches(object: CloudflareR2Object | null, owner: string, source: StudyDraftSource): boolean {
  return Boolean(object && object.size === source.size && object.httpMetadata?.contentType === source.media_type
    && object.customMetadata?.account_id === owner && object.customMetadata?.sha256 === source.sha256
    && object.customMetadata?.media_type === source.media_type && object.customMetadata?.size === String(source.size)
    && /^\d{13}$/.test(object.customMetadata?.expires_at || ""));
}
export async function uploadStudyImageDraft(request: Request, env: CloudflareEnv, client: SupabaseClient, owner: string, id: string,
  options: { canUpload?: typeof accountCanUploadImages; now?: () => number } = {}): Promise<Response> {
  if (request.method !== "PUT") reject(405, "method_not_allowed", copy.invalid);
  if (!studyDraftId(id)) reject(400, "study_draft_invalid", copy.invalid);
  if (!await (options.canUpload || accountCanUploadImages)(client, owner)) reject(403, "images_locked", copy.locked);
  const bucket = env.R2_CONVERSATIONS;
  if (!bucket) reject(503, "study_draft_unavailable", copy.unavailable);
  const type = request.headers.get("content-type") || "", hash = request.headers.get("x-image-sha256") || "";
  if (!STUDY_DRAFT_TYPES.includes(type as typeof STUDY_DRAFT_TYPES[number]) || !/^[a-f0-9]{64}$/.test(hash)) reject(400, "study_draft_invalid", copy.invalid);
  const bytes = await bytesFrom(request, STUDY_DRAFT_MAX_BYTES);
  if (!bytes.length || await contentHash(bytes) !== hash) reject(400, "study_draft_invalid", copy.invalid);
  const source: StudyDraftSource = { type: "study_draft", id, media_type: type, size: bytes.length, sha256: hash };
  const now = (options.now || Date.now)(), key = keyFor(owner, id);
  const existing = await bucket!.head(key);
  if (existing && !matches(existing, owner, source)) reject(409, "study_draft_conflict", copy.invalid);
  const expiry = existing?.customMetadata?.expires_at || String(now + STUDY_DRAFT_TTL_MS);
  if (Number(expiry) <= now) reject(410, "study_draft_expired", copy.expired);
  // Register cleanup before any bytes. Concurrent losing writes leave harmless markers.
  const marker = markerFor(expiry, owner, id);
  const indexed = await bucket!.put(marker, "", { customMetadata: { expires_at: expiry, account_id: owner, id } });
  if (!indexed || !await bucket!.head(marker)) reject(503, "study_draft_unavailable", copy.unavailable);
  if (!existing) await bucket!.put(key, bytes, {
    onlyIf: { etagDoesNotMatch: "*" }, sha256: hash,
    httpMetadata: { contentType: type, cacheControl: "private, no-store" },
    customMetadata: { account_id: owner, sha256: hash, media_type: type, size: String(bytes.length), expires_at: expiry },
  });
  const stored = await bucket!.head(key);
  if (!matches(stored, owner, source)) reject(stored ? 409 : 503, stored ? "study_draft_conflict" : "study_draft_unavailable", copy.unavailable);
  const confirmedExpiry = stored!.customMetadata!.expires_at;
  if (Number(confirmedExpiry) <= now) reject(410, "study_draft_expired", copy.expired);
  // Confirm the winning object's cleanup index even when another request won the conditional put.
  if (confirmedExpiry !== expiry) {
    const winningMarker = markerFor(confirmedExpiry, owner, id);
    if (!await bucket!.head(winningMarker)) reject(503, "study_draft_unavailable", copy.unavailable);
  }
  return reply(200, { ok: true, source, expiresAt: Number(confirmedExpiry) });
}
export async function resolveStudyImageDrafts(messages: unknown, owner: string, client: SupabaseClient, env: CloudflareEnv,
  options: { canUpload?: typeof accountCanUploadImages; now?: () => number } = {}): Promise<unknown> {
  if (!Array.isArray(messages)) return messages;
  const blocks = messages.flatMap(m => Array.isArray(m?.content) ? m.content : []);
  if (!blocks.some(b => b?.type === "image" && b.source?.type === "study_draft")) return messages;
  if (!await (options.canUpload || accountCanUploadImages)(client, owner)) reject(403, "images_locked", copy.locked);
  const bucket = env.R2_CONVERSATIONS;
  if (!bucket) reject(503, "study_draft_unavailable", copy.unavailable);
  let expanded = new TextEncoder().encode(JSON.stringify(messages)).length;
  const cache = new Map<string, { source: StudyDraftSource; data: string }>();
  const result = [];
  for (const message of messages) {
    if (!Array.isArray(message?.content)) { result.push(message); continue; }
    const content = [];
    for (const block of message.content) {
      if (block?.type !== "image" || block.source?.type !== "study_draft") { content.push(block); continue; }
      const source = block.source;
      if (!validStudyDraftSource(source)) reject(400, "study_draft_invalid", copy.invalid);
      expanded += 4 * Math.ceil(source.size / 3);
      if (expanded > 5_500_000) reject(413, "study_draft_too_large", copy.tooLarge);
      let cached = cache.get(source.id);
      if (cached && (cached.source.id !== source.id || cached.source.sha256 !== source.sha256 || cached.source.media_type !== source.media_type || cached.source.size !== source.size)) reject(409, "study_draft_conflict", copy.invalid);
      if (!cached) {
        const object = await bucket!.get(keyFor(owner, source.id));
        if (!object) reject(404, "study_draft_missing", copy.expired);
        if (!matches(object, owner, source)) reject(409, "study_draft_conflict", copy.invalid);
        if (Number(object!.customMetadata!.expires_at) <= (options.now || Date.now)()) reject(410, "study_draft_expired", copy.expired);
        const bytes = await bytesFrom(new Request("https://storage.invalid", { method: "POST", body: object!.body, duplex: "half" } as RequestInit), source.size);
        if (bytes.length !== source.size || await contentHash(bytes) !== source.sha256) reject(409, "study_draft_conflict", copy.invalid);
        cached = { source, data: Buffer.from(bytes).toString("base64") }; cache.set(source.id, cached);
      }
      content.push({ type: "image", source: { type: "base64", media_type: source.media_type, data: cached.data } });
    }
    result.push({ ...message, content });
  }
  return result;
}
/** At most 200 markers per run; lexical expiry order avoids scanning conversation objects. */
export async function expireStudyImageDrafts(bucket: CloudflareR2BucketBinding, now = Date.now()) {
  let removed = 0, cursor: string | undefined;
  for (let pageNumber = 0; pageNumber < 2; pageNumber++) {
    const page = await bucket.list({ prefix: PREFIX, limit: 100, ...(cursor ? { cursor } : {}) });
    for (const marker of page.objects) {
      const [expiry, owner, id] = marker.key.slice(PREFIX.length).split("/");
      if (!/^\d{13}$/.test(expiry) || !owner || !studyDraftId(id)) continue;
      if (Number(expiry) > now) return { removed };
      const key = keyFor(owner, id), object = await bucket.head(key);
      // A stale marker must never delete an object with a different lifetime.
      if (object?.customMetadata?.expires_at === expiry && object.customMetadata.account_id === owner) await bucket.delete(key);
      await bucket.delete(marker.key); removed++;
    }
    if (!page.truncated || !page.cursor) break;
    cursor = page.cursor;
  }
  return { removed };
}
