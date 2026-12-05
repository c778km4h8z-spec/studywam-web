/** Images a learner attaches to a teammate message, in their own IndexedDB database keyed by account, conversation and
 * message, so the discussion record itself stays small. On Pro and above they also go to the teammates cloud
 * (src/cloud/teammatesSync.ts). Each request carries only the images of the learner message it answers. */
export type TeammateImage = { blob: Blob; mediaType: string };
/** New rows keep the picture as an ArrayBuffer (`bytes`): an iOS home-screen app can store a Blob it later cannot read back.
 * Older rows hold a `blob` instead and are still read. */
type Row = { key: string; scope: string; messageId: string; index: number; mediaType: string; bytes?: ArrayBuffer; blob?: Blob };

const DB = "studywam-teammate-images-v1", STORE = "images";
export { TEAMMATE_IMAGE_MEDIA_TYPES } from "../../shared/teammateImages.ts";

const scopeOf = (ownerId: string, sessionId: string) => `${ownerId}\u0000${sessionId}`;

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore(STORE, { keyPath: "key" });
      store.createIndex("scope", "scope");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const database = await open();
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const transaction = database.transaction(STORE, mode);
      const request = work(transaction.objectStore(STORE));
      transaction.oncomplete = () => resolve(request ? request.result : undefined);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally { database.close(); }
}

export async function saveTeammateImages(ownerId: string, sessionId: string, messageId: string, images: readonly TeammateImage[]): Promise<void> {
  if (!images.length) return;
  const scope = scopeOf(ownerId, sessionId);
  const bytes = await Promise.all(images.map(image => image.blob.arrayBuffer()));
  await run("readwrite", store => {
    images.forEach((image, index) => store.put({ key: `${scope}\u0000${messageId}\u0000${index}`, scope, messageId, index, bytes: bytes[index], mediaType: image.mediaType } satisfies Row));
  });
}

export async function readTeammateImages(ownerId: string, sessionId: string, messageId: string): Promise<TeammateImage[]> {
  const rows = await run<Row[]>("readonly", store => store.index("scope").getAll(scopeOf(ownerId, sessionId))) || [];
  const found: TeammateImage[] = [];
  for (const row of rows.filter(row => row.messageId === messageId).sort((a, b) => a.index - b.index)) {
    try {
      const blob = row.bytes instanceof ArrayBuffer ? new Blob([row.bytes], { type: row.mediaType }) : row.blob;
      if (!blob || !(await blob.arrayBuffer()).byteLength) continue; // Unreadable or empty: treated as missing.
      found.push({ blob, mediaType: row.mediaType });
    } catch { /* An unreadable stored picture counts as missing, so a later sync can fetch it again. */ }
  }
  return found;
}

/** Deletes a conversation's images; with `keep`, only those of messages no longer in it. */
export async function deleteTeammateImages(ownerId: string, sessionId: string, keep?: ReadonlySet<string>): Promise<void> {
  const rows = await run<Row[]>("readonly", store => store.index("scope").getAll(scopeOf(ownerId, sessionId))) || [];
  const stale = rows.filter(row => !keep?.has(row.messageId));
  if (stale.length) await run("readwrite", store => { stale.forEach(row => store.delete(row.key)); });
}

/** Account erasure: every teammate image of this account in this browser. */
export async function deleteOwnerTeammateImages(ownerId: string): Promise<void> {
  const rows = await run<Row[]>("readonly", store => store.getAll()) || [];
  const owned = rows.filter(row => row.scope.startsWith(`${ownerId}\u0000`));
  if (owned.length) await run("readwrite", store => { owned.forEach(row => store.delete(row.key)); });
}

/** Model content blocks for a message's images, in the same shape the ordinary chat sends. */
export async function teammateImageBlocks(images: readonly TeammateImage[]) {
  return Promise.all(images.map(async image => {
    const bytes = new Uint8Array(await image.blob.arrayBuffer());
    let binary = "";
    for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
    return { type: "image" as const, source: { type: "base64" as const, media_type: image.mediaType, data: btoa(binary) } };
  }));
}
