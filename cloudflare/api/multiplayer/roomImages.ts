import type { CloudflareR2BucketBinding } from "../types.ts";
import { MULTIPLAYER_IMAGE_MEDIA_TYPES } from "../../../shared/multiplayerProtocol.ts";

/** Pictures in multiplayer rooms (docs/ROOM_COMPOSER_PLAN.md, PR 2). They live in the private conversations bucket under
 * the uploader's own prefix, so deleting an account (which removes its whole `${userId}/` prefix) removes them too:
 *   `${userId}/multiplayer-images/${roomId}/${imageId}`
 * The browser never sees the bucket: the rooms endpoint stores and serves them to members, and the room's object checks
 * and reads them for the AI. */

export const roomImagePrefix = (userId: string, roomId: string) => `${userId}/multiplayer-images/${roomId}/`;
export const roomImageKey = (userId: string, roomId: string, imageId: string) => `${roomImagePrefix(userId, roomId)}${imageId}`;

/** What the room's object needs from the bucket (a port, so tests can use a map). */
export type RoomImagePorts = {
  /** The stored picture's media type, or null when there is none under this key. */
  head(key: string): Promise<{ mediaType: string } | null>;
  /** The picture as an image block's data, or null. */
  read(key: string): Promise<{ mediaType: string; base64: string } | null>;
  /** All keys under a prefix, including subsequent R2 pages. */
  list(prefix: string): Promise<string[]>;
  /** Deletes these keys; throws when a delete failed. */
  remove(keys: readonly string[]): Promise<void>;
};

const allowed = (type: unknown): type is string => typeof type === "string" && (MULTIPLAYER_IMAGE_MEDIA_TYPES as readonly string[]).includes(type);
/** R2 deletes at most 1000 keys per call. */
export const R2_DELETE_BATCH = 1000;

export async function deleteKeys(bucket: Pick<CloudflareR2BucketBinding, "delete">, keys: readonly string[]): Promise<void> {
  for (let at = 0; at < keys.length; at += R2_DELETE_BATCH) await bucket.delete(keys.slice(at, at + R2_DELETE_BATCH));
}
export function base64Of(bytes: Uint8Array): string {
  let text = "";
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
}

export function bucketRoomImages(bucket: CloudflareR2BucketBinding): RoomImagePorts {
  return {
    async head(key) {
      const object = await bucket.head(key);
      const mediaType = object?.httpMetadata?.contentType;
      return object && allowed(mediaType) ? { mediaType } : null;
    },
    async read(key) {
      const object = await bucket.get(key);
      const mediaType = object?.httpMetadata?.contentType;
      if (!object || !allowed(mediaType)) return null;
      return { mediaType, base64: base64Of(new Uint8Array(await new Response(object.body).arrayBuffer())) };
    },
    async list(prefix) {
      const keys: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await bucket.list({ prefix, limit: 1000, ...(cursor ? { cursor } : {}) });
        keys.push(...page.objects.map(object => object.key));
        if (!page.truncated) break;
        if (!page.cursor || page.cursor === cursor) throw new Error("room_image_list_cursor_missing");
        cursor = page.cursor;
      } while (true);
      return keys;
    },
    remove: keys => deleteKeys(bucket, keys),
  };
}

/** Whether the bytes begin like the picture type they are claimed to be (the type is served back as the Content-Type). */
export function looksLike(mediaType: string, bytes: Uint8Array): boolean {
  const at = (offset: number, text: string) => [...text].every((character, index) => bytes[offset + index] === character.charCodeAt(0));
  switch (mediaType) {
    case "image/jpeg": return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    case "image/png": return bytes[0] === 0x89 && at(1, "PNG");
    case "image/gif": return at(0, "GIF8");
    case "image/webp": return at(0, "RIFF") && at(8, "WEBP");
    default: return false;
  }
}
