import { parseRoundJob, ROUND_JOB_MAX_BYTES, type TeammateRoundJob } from "../../../shared/teammateRoundJob.ts";
import type { CloudflareR2BucketBinding } from "../types.ts";

/** Teammate rounds the server runs, in the private conversations bucket under the account's own prefix (so account
 * deletion removes them with everything else): the round itself, and the learner message's pictures beside it. */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const validRoundOwner = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
export const validRoundId = validRoundOwner;
export const roundPrefix = (ownerId: string) => `${ownerId}/teammate-rounds/`;
const roundKey = (ownerId: string, roundId: string) => `${roundPrefix(ownerId)}${roundId}.json`;
const imagesKey = (ownerId: string, roundId: string) => `${roundPrefix(ownerId)}${roundId}.images.json`;
/** The pictures of one learner message, as image blocks (at most four, as the submit endpoint allows). */
export const ROUND_IMAGES_MAX_BYTES = 5_500_000;
const META = { contentType: "application/json; charset=utf-8", cacheControl: "private, no-store" };

export type StoredRound = { job: TeammateRoundJob; etag: string };
/** One small object per open round, so maintenance lists open rounds without listing every account's conversations. */
export const ROUND_INDEX_PREFIX = "teammate-rounds-index/";
const indexKey = (ownerId: string, roundId: string) => `${ROUND_INDEX_PREFIX}${ownerId}/${roundId}`;
export async function indexRound(bucket: CloudflareR2BucketBinding, ownerId: string, roundId: string): Promise<void> {
  await bucket.put(indexKey(ownerId, roundId), "", { httpMetadata: META, customMetadata: { account_id: ownerId } });
}
/** The indexed rounds, as owner and round ids (at most `limit`). */
export async function listIndexedRounds(bucket: CloudflareR2BucketBinding, limit = 1000): Promise<{ ownerId: string; roundId: string }[]> {
  const rounds: { ownerId: string; roundId: string }[] = [];
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix: ROUND_INDEX_PREFIX, limit: 1000, ...(cursor ? { cursor } : {}) });
    for (const object of page.objects) {
      const [ownerId, roundId, extra] = object.key.slice(ROUND_INDEX_PREFIX.length).split("/");
      if (extra === undefined && validRoundOwner(ownerId) && validRoundId(roundId)) rounds.push({ ownerId, roundId });
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor && rounds.length < limit);
  return rounds.slice(0, limit);
}

async function text(bucket: CloudflareR2BucketBinding, key: string, max: number): Promise<{ text: string; etag: string } | null> {
  const object = await bucket.get(key);
  if (!object) return null;
  if ((object.size ?? 0) > max) return null;
  return { text: await new Response(object.body).text(), etag: object.etag || "" };
}
export async function readRound(bucket: CloudflareR2BucketBinding, ownerId: string, roundId: string): Promise<StoredRound | null> {
  const stored = await text(bucket, roundKey(ownerId, roundId), ROUND_JOB_MAX_BYTES);
  const job = stored ? parseRoundJob(stored.text) : null;
  return job && stored && job.id === roundId ? { job, etag: stored.etag } : null;
}
/** Writes the round; with `etag`, only if nobody else wrote it since (null when they did). */
export async function writeRound(bucket: CloudflareR2BucketBinding, ownerId: string, job: TeammateRoundJob, etag?: string): Promise<string | null> {
  const body = JSON.stringify(job);
  if (body.length > ROUND_JOB_MAX_BYTES) throw Object.assign(new Error("round_too_large"), { reason: "round_too_large" });
  const result = await bucket.put(roundKey(ownerId, job.id), body, { httpMetadata: META, customMetadata: { account_id: ownerId },
    ...(etag !== undefined ? { onlyIf: { etagMatches: etag } } : {}) }) as { etag?: string } | null;
  return result ? result.etag || "" : null;
}
export async function writeRoundImages(bucket: CloudflareR2BucketBinding, ownerId: string, roundId: string, images: readonly unknown[]): Promise<void> {
  await bucket.put(imagesKey(ownerId, roundId), JSON.stringify(images), { httpMetadata: META, customMetadata: { account_id: ownerId } });
}
export async function readRoundImages(bucket: CloudflareR2BucketBinding, ownerId: string, roundId: string): Promise<unknown[]> {
  const stored = await text(bucket, imagesKey(ownerId, roundId), ROUND_IMAGES_MAX_BYTES);
  if (!stored) return [];
  try { const images = JSON.parse(stored.text); return Array.isArray(images) ? images : []; } catch { return []; }
}
export async function deleteRound(bucket: CloudflareR2BucketBinding, ownerId: string, roundId: string): Promise<void> {
  await bucket.delete([roundKey(ownerId, roundId), imagesKey(ownerId, roundId), indexKey(ownerId, roundId)]);
}
/** The account's stored rounds (ids only). */
export async function listRoundIds(bucket: CloudflareR2BucketBinding, ownerId: string): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix: roundPrefix(ownerId), limit: 100, ...(cursor ? { cursor } : {}) });
    for (const object of page.objects) {
      const id = object.key.slice(roundPrefix(ownerId).length).replace(/\.json$/, "");
      if (validRoundId(id)) ids.push(id);
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor && ids.length < 1000);
  return ids;
}

/** Image blocks as the browser sends them (base64, the image types the chat accepts). */
export function validRoundImages(value: unknown, max: number): value is unknown[] {
  return Array.isArray(value) && value.length <= max && value.every(block => {
    const item = block as { type?: unknown; source?: { type?: unknown; media_type?: unknown; data?: unknown } };
    return item && item.type === "image" && item.source?.type === "base64" && ["image/jpeg", "image/png", "image/webp", "image/gif"].includes(String(item.source.media_type))
      && typeof item.source.data === "string" && item.source.data.length > 0 && /^[A-Za-z0-9+/=]+$/.test(item.source.data);
  });
}
