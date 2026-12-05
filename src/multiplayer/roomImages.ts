import type { CompressedStudyImage } from "../images/imageCompression.ts";

/** Pictures in a room (docs/ROOM_COMPOSER_PLAN.md, PR 2), without React: where a picture lives, the cache of the ones
 * on screen, and the order of sending (upload first, then the message). */

export type RoomImageRef = { roomId: string; uploaderId: string; imageId: string };
type UrlApi = { create(blob: Blob): string; revoke(url: string): void };

/** The pictures a room shows, each fetched once and kept as an object URL until `release` (when the room closes on
 * screen). A failed fetch is not remembered, so the next look tries again. */
export class RoomImageCache {
  private load: (ref: RoomImageRef) => Promise<Blob>;
  private urlApi: UrlApi;
  private pending = new Map<string, Promise<string>>();
  private ready = new Map<string, string>();
  private generation = 0;
  constructor(load: (ref: RoomImageRef) => Promise<Blob>, urlApi: UrlApi = { create: blob => URL.createObjectURL(blob), revoke: url => URL.revokeObjectURL(url) }) {
    this.load = load; this.urlApi = urlApi;
  }
  get(ref: RoomImageRef): Promise<string> {
    const key = `${ref.roomId}/${ref.uploaderId}/${ref.imageId}`, known = this.pending.get(key);
    if (known) return known;
    const generation = this.generation;
    const made = this.load(ref).then(blob => {
      const url = this.urlApi.create(blob);
      // Released while it was loading: nobody keeps this URL.
      if (generation !== this.generation) this.urlApi.revoke(url); else this.ready.set(key, url);
      return url;
    });
    this.pending.set(key, made);
    made.catch(() => { if (this.pending.get(key) === made) this.pending.delete(key); });
    return made;
  }
  release(): void {
    this.generation++;
    for (const url of this.ready.values()) this.urlApi.revoke(url);
    this.ready.clear(); this.pending.clear();
  }
}

export type SendOutcome = { ok: true } | { ok: false; reason: "images_locked" | "upload_failed" };
/** Sends a message with pictures: the pictures are uploaded one after another, then the message goes out with their ids.
 * A picture that failed to upload stops the send before anything is said, so the caller keeps the draft; pictures that
 * were uploaded stay in `uploaded` and are not uploaded again on a retry. */
export async function sendRoomMessage(input: {
  text: string; images: readonly CompressedStudyImage[]; uploaded: Map<CompressedStudyImage, string>;
  upload: (image: CompressedStudyImage) => Promise<string>; say: (text: string, imageIds: string[]) => void;
}): Promise<SendOutcome> {
  const ids: string[] = [];
  for (const image of input.images) {
    let id = input.uploaded.get(image);
    if (!id) {
      try { id = await input.upload(image); }
      catch (cause) { return { ok: false, reason: (cause as { reason?: string })?.reason === "images_locked" ? "images_locked" : "upload_failed" }; }
      input.uploaded.set(image, id);
    }
    ids.push(id);
  }
  input.say(input.text, ids);
  return { ok: true };
}
