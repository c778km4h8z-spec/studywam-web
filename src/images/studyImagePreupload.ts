import { contentHash } from "../../shared/conversationCloud.ts";
import { validStudyDraftSource, type StudyDraftSource } from "../../shared/studyImageDraft.ts";
import { attachmentOwnerFromToken } from "../ai/attachmentReferences.ts";
import { fetchWithAuthRetry, awaitWithAbort, type AuthSessionGetter, type AuthFetch } from "../auth/sessionRequest.ts";
import { studyImageUploadCopy as copy } from "../copy/studyImageUpload.ts";
export type UploadAuth = { accessToken: string; getSession?: AuthSessionGetter; fetchImpl?: AuthFetch; signal?: AbortSignal };
export type UploadImage = { base64?: string; mediaType?: string; blob?: Blob };
export type UploadState = "uploading" | "ready" | "failed" | "inline";
type Entry = { id: string; hash: string; size: number; type: string; state: UploadState; source?: StudyDraftSource; expiresAt?: number; promise?: Promise<void>; error?: Error };
const entries = new Map<string, Entry>();
const imageStates = new WeakMap<object, { owner: string; entry: Pick<Entry, "state" | "expiresAt"> }>();
/** Only newly selected images opt in; restored/history images keep their inline path. */
export function rememberSelectedStudyImage(image: UploadImage, owner: string | undefined) {
  if (owner) imageStates.set(image, { owner, entry: { state: "uploading" } });
}
export function registerStudyDraftImage(image: UploadImage, owner: string) {
  return Boolean(owner && image.base64 && imageStates.get(image)?.owner === owner);
}
export function hasUnreadyDraftImages(images: readonly (UploadImage & { preparation?: unknown })[]) {
  return images.some(image => {
    if (image.preparation || !image.base64) return true;
    const entry = imageStates.get(image)?.entry;
    if (entry?.state === "ready" && (entry.expiresAt || 0) <= Date.now() + 30_000) {
      entry.state = "failed"; notify();
    }
    return entry?.state === "uploading" || entry?.state === "failed";
  });
}
const listeners = new Set<() => void>();
const notify = () => listeners.forEach(listener => listener());
const bytesFor = (data: string) => Uint8Array.from(atob(data), c => c.charCodeAt(0));
export const subscribeStudyUploads = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export function sameOwnerSession(owner: string, getSession?: AuthSessionGetter): AuthSessionGetter | undefined {
  return getSession ? async options => {
    const session = await getSession(options);
    if (!session?.access_token || attachmentOwnerFromToken(session.access_token) !== owner) throw new Error(copy.changed);
    return session;
  } : undefined;
}
function ownerFor(auth: UploadAuth) {
  const owner = attachmentOwnerFromToken(auth.accessToken);
  if (!owner) throw new Error(copy.changed);
  return owner;
}
function trim() {
  for (const [key, entry] of entries) if (!entry.promise && entry.expiresAt && entry.expiresAt <= Date.now()) entries.delete(key);
  while (entries.size >= 256) {
    const old = [...entries].find(([, entry]) => !entry.promise);
    if (!old) throw new Error(copy.uploadFailed);
    entries.delete(old[0]);
  }
}
export async function studyUploadKey(image: UploadImage, owner: string): Promise<string | null> {
  if (!image.base64 || !image.mediaType) return null;
  return `${owner}:${image.mediaType}:${await contentHash(bytesFor(image.base64))}`;
}
export function studyUploadState(key: string | null, image: UploadImage, owner: string): UploadState | undefined {
  const registered = imageStates.get(image);
  const cached = key ? entries.get(key) : undefined;
  if (cached && registered?.owner === owner) registered.entry = cached;
  const entry = cached || (registered?.owner === owner ? registered.entry : undefined);
  if (entry?.state === "ready" && (entry.expiresAt || 0) <= Date.now() + 30_000) entry.state = "failed";
  return entry?.state;
}
export function markStudyDraftImageFailed(image: UploadImage, owner: string) {
  const registered = imageStates.get(image);
  if (registered?.owner === owner) { registered.entry.state = "failed"; notify(); }
}
export function forgetStudyDrafts(owner: string) {
  for (const [key, entry] of entries) if (key.startsWith(`${owner}:`)) { entry.source = undefined; entry.expiresAt = 1; entry.state = "failed"; entry.error = new Error(copy.uploadFailed); }
  notify();
}
/** Keeps only bounded confirmation metadata and an in-flight Promise, never auth or image copies. */
export async function prepareStudyImage(image: UploadImage, auth: UploadAuth, retry = false): Promise<void> {
  const owner = ownerFor(auth);
  if (imageStates.has(image) && imageStates.get(image)!.owner !== owner) throw new Error(copy.changed);
  const key = await studyUploadKey(image, owner);
  if (!key) return;
  let entry = entries.get(key);
  if (entry) imageStates.set(image, { owner, entry });
  if (entry?.promise) return awaitWithAbort(entry.promise, auth.signal);
  if (entry?.state === "inline" || entry?.state === "ready" && (entry.expiresAt || 0) > Date.now() + 30_000) return;
  if (entry?.state === "failed" && !retry) throw entry.error || new Error(copy.uploadFailed);
  const bytes = bytesFor(image.base64!);
  if (!entry || entry.expiresAt && entry.expiresAt <= Date.now() + 30_000) {
    trim(); entry = { id: crypto.randomUUID(), hash: key.slice(key.lastIndexOf(":") + 1), size: bytes.length, type: image.mediaType!, state: "uploading" }; entries.set(key, entry);
  }
  const current = entry;
  imageStates.set(image, { owner, entry: current });
  current.state = "uploading"; current.error = undefined;
  // The upload outlives a preview unmount and has a bounded network lifetime.
  current.promise = (async () => {
    try {
      const response = await fetchWithAuthRetry(`/api/conversations?draftImage=${encodeURIComponent(current.id)}`, {
        method: "PUT", signal: AbortSignal.timeout(60_000), accessToken: auth.accessToken, getSession: sameOwnerSession(owner, auth.getSession), fetchImpl: auth.fetchImpl,
        headers: { "Content-Type": current.type, "X-Image-Sha256": current.hash }, body: bytes,
      });
      if (response.status === 405) { current.state = "inline"; return; }
      const data = await response.json().catch(() => null);
      if (!response.ok || !validStudyDraftSource(data?.source) || data.source.id !== current.id || data.source.sha256 !== current.hash
        || data.source.size !== current.size || data.source.media_type !== current.type || !Number.isSafeInteger(data.expiresAt)
        || data.expiresAt <= Date.now() || data.expiresAt > Date.now() + 24 * 60 * 60 * 1000 + 60_000) {
        throw new Error(typeof data?.error === "string" ? data.error : copy.uploadFailed);
      }
      current.source = data.source; current.expiresAt = data.expiresAt; current.state = "ready";
    } catch (error) {
      current.state = "failed"; current.error = error instanceof Error ? error : new Error(copy.uploadFailed); throw current.error;
    } finally { current.promise = undefined; notify(); }
  })();
  notify();
  return awaitWithAbort(current.promise, auth.signal);
}
/** Rewrites only selected draft images. Historical inline pictures remain inline. */
export async function referencePreparedStudyImages(messages: unknown[], auth: UploadAuth): Promise<unknown[]> {
  const owner = attachmentOwnerFromToken(auth.accessToken);
  if (!owner) return messages;
  const result = [];
  for (const message of messages as any[]) {
    if (!Array.isArray(message?.content)) { result.push(message); continue; }
    const content = [];
    for (const block of message.content) {
      if (block?.type !== "image" || block.source?.type !== "base64") { content.push(block); continue; }
      if (typeof block.source.data !== "string" || !block.source.data) throw new Error(copy.wait);
      const image = { base64: block.source.data, mediaType: block.source.media_type };
      const key = await studyUploadKey(image, owner);
      const entry = key ? entries.get(key) : undefined;
      // Historical retries keep inline bytes when a draft is gone/failed/expired. The server can reconnect its existing job.
      content.push(entry?.state === "ready" && entry.source && (entry.expiresAt || 0) > Date.now() + 30_000 ? { ...block, source: entry.source } : block);
    }
    result.push({ ...message, content });
  }
  if (auth.signal?.aborted) throw auth.signal.reason || new DOMException("Aborted", "AbortError");
  return result;
}
