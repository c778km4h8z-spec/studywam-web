import { awaitWithAbort, fetchWithAuthRetry } from "./auth/sessionRequest.ts";
import { compressWrongBookImageForCloud } from "./images/imageCompression.ts";
import { cloudCopy } from "./copy/cloud.ts";

const ENDPOINT = "/.netlify/functions/wrong-book-images";
const MANIFEST_PREFIX = "studywam-wrong-book-cloud-images-v1:";
const DELETE_QUEUE_PREFIX = "studywam-wrong-book-cloud-image-deletes-v1:";

type AuthOptions = {
  accessToken: string;
  getSession?: ((options?: { force?: boolean }) => Promise<any>) | null;
  onAuthFailure?: (() => void) | null;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
};

type Entry = {
  id: string;
  imageId?: string | null;
  imageIds?: string[];
  cloudImageMissing?: boolean;
};

// 本地存储层返回的图片记录：主键和 Blob 在旧数据里都可能缺失，取用前各自判空。
type StoredImage = { id?: string; blob?: Blob | null; size?: number; createdAt?: string | number | null } | null;

function imageIdsFor(entry: Entry) {
  return entry.imageIds?.length ? entry.imageIds : entry.imageId ? [entry.imageId] : [];
}

function readJson(storage: Storage, key: string, fallback: any) {
  try {
    const value = JSON.parse(storage.getItem(key) || "null");
    return value && typeof value === "object" ? value : fallback;
  } catch {
    return fallback;
  }
}

function readStringArray(storage: Storage, key: string) {
  const value = readJson(storage, key, []);
  return Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];
}

async function request(action: string, payload: Record<string, unknown>, options: AuthOptions) {
  if (options.signal?.aborted) throw options.signal.reason || new Error("Request aborted");
  const response = await fetchWithAuthRetry(ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, ...payload }),
    accessToken: options.accessToken,
    getSession: options.getSession || undefined,
    onAuthFailure: options.onAuthFailure || undefined,
    fetchImpl: options.fetchImpl || globalThis.fetch,
    signal: options.signal,
  });
  if (options.signal?.aborted) throw options.signal.reason || new Error("Request aborted");
  let data: any = {};
  try {
    data = await awaitWithAbort(response.json(), options.signal);
  } catch (error) {
    if (options.signal?.aborted) throw error;
  }
  if (options.signal?.aborted) throw options.signal.reason || new Error("Request aborted");
  if (!response.ok) {
    const error = Object.assign(new Error(data.error || cloudCopy.imageSyncFailed), {
      status: response.status,
      reason: data.reason || "wrong_book_image_cloud_failed",
    });
    throw error;
  }
  return data;
}

async function uploadBinary(
  entryId: string,
  imageId: string,
  blob: Blob,
  options: AuthOptions,
) {
  if (options.signal?.aborted) throw options.signal.reason || new Error("Request aborted");
  const query = new URLSearchParams({ entryId, imageId });
  const response = await fetchWithAuthRetry(`${ENDPOINT}?${query.toString()}`, {
    method: "PUT",
    headers: { "Content-Type": "image/jpeg" },
    body: blob,
    accessToken: options.accessToken,
    getSession: options.getSession || undefined,
    onAuthFailure: options.onAuthFailure || undefined,
    fetchImpl: options.fetchImpl || globalThis.fetch,
    signal: options.signal,
  });
  // Netlify's legacy function only exposes the JSON contract. A 404/405 is
  // therefore a compatibility signal, not a failed upload.
  if (response.status === 404 || response.status === 405) return false;
  let data: any = {};
  try {
    data = await awaitWithAbort(response.json(), options.signal);
  } catch (error) {
    if (options.signal?.aborted) throw error;
  }
  if (!response.ok) {
    throw Object.assign(new Error(data.error || cloudCopy.imageSyncFailed), {
      status: response.status,
      reason: data.reason || "wrong_book_image_cloud_failed",
    });
  }
  return true;
}

function blobAsDataUrl(blob: Blob, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason || new Error("Request aborted"));
      return;
    }
    const reader = new FileReader();
    const abort = () => {
      reader.abort();
      reject(signal?.reason || new Error("Request aborted"));
    };
    reader.onerror = () => reject(new Error(cloudCopy.imageReadFailed));
    reader.onload = () => resolve(String(reader.result || ""));
    signal?.addEventListener("abort", abort, { once: true });
    reader.onloadend = () => signal?.removeEventListener("abort", abort);
    reader.readAsDataURL(blob);
  });
}

const MAX_CLOUD_IMAGE_BYTES = 900 * 1024;

/**
 * R2 对象通过同源授权端点读取；历史 Supabase 对象仍使用短时效签名 URL。
 * 因此只有同源 URL 带登录凭证，跨源签名 URL 保持原来的 bearer-token 语义。
 */
async function fetchCloudImage(url: string, options: AuthOptions) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const response = url.startsWith("/")
    ? await fetchWithAuthRetry(url, {
      method: "GET",
      accessToken: options.accessToken,
      getSession: options.getSession || undefined,
      onAuthFailure: options.onAuthFailure || undefined,
      fetchImpl,
      signal: options.signal,
    })
    : await fetchImpl(url, options.signal ? { signal: options.signal } : undefined);
  if (!response.ok) throw new Error(cloudCopy.imageDownloadFailed);
  const blob = await awaitWithAbort(response.blob(), options.signal);
  if (!blob.size || blob.size > MAX_CLOUD_IMAGE_BYTES) {
    throw new Error(cloudCopy.imageIncomplete);
  }
  return blob.type === "image/jpeg" ? blob : new Blob([blob], { type: "image/jpeg" });
}

function fingerprint(image: NonNullable<StoredImage>) {
  // 调用处都先 `if (!image?.blob) continue` 过滤过，这里只是把可空的类型写实。
  return `${Number(image.size || image.blob?.size || 0)}:${String(image.createdAt || "")}`;
}

export async function deleteWrongBookCloudEntry(
  userId: string,
  entryId: string,
  options: AuthOptions,
  storage: Storage = globalThis.localStorage,
) {
  if (options.signal?.aborted) return false;
  const queueKey = `${DELETE_QUEUE_PREFIX}${userId}`;
  const queued = new Set<string>(readStringArray(storage, queueKey));
  queued.add(entryId);
  storage.setItem(queueKey, JSON.stringify([...queued]));
  try {
    await request("deleteEntry", { entryId }, options);
    queued.delete(entryId);
    storage.setItem(queueKey, JSON.stringify([...queued]));
    const manifestKey = `${MANIFEST_PREFIX}${userId}`;
    const manifest = readJson(storage, manifestKey, {});
    if (manifest && !Array.isArray(manifest)) {
      for (const key of Object.keys(manifest)) {
        if (key.startsWith(`${entryId}:`)) delete manifest[key];
      }
      storage.setItem(manifestKey, JSON.stringify(manifest));
    }
    return true;
  } catch {
    return false;
  }
}

export async function retryWrongBookCloudDeletes(
  userId: string,
  options: AuthOptions,
  storage: Storage = globalThis.localStorage,
) {
  const queueKey = `${DELETE_QUEUE_PREFIX}${userId}`;
  const queued = readStringArray(storage, queueKey);
  let remaining = 0;
  for (const entryId of queued) {
    if (options.signal?.aborted) break;
    if (!(await deleteWrongBookCloudEntry(userId, entryId, options, storage))) remaining += 1;
  }
  return { retried: queued.length, remaining };
}

/**
 * Downloads one entry's images that are not on this device yet, right now (the periodic sync below does the same for every entry
 * but runs on a timer). Used when a screen needs the pictures at once, such as the review conversation. Returns how many arrived;
 * a plan or opt-in gate is the caller's job, and a refusal from the server (no cloud plan) reads as 0.
 */
export async function restoreWrongBookEntryImages({
  userId,
  entry,
  getImage,
  saveImage,
  options,
  storage = globalThis.localStorage,
}: {
  userId: string;
  entry: Entry;
  getImage: (id: string) => Promise<StoredImage>;
  saveImage: (image: { id: string; blob: Blob }) => Promise<unknown>;
  options: AuthOptions;
  storage?: Storage;
}) {
  const imageIds = imageIdsFor(entry);
  if (!entry?.id || imageIds.length === 0) return 0;
  const local = await Promise.all(imageIds.map((imageId) => getImage(imageId)));
  const missingIds = imageIds.filter((_imageId, index) => !local[index]?.blob);
  if (!missingIds.length) return 0;
  const result = await request("download", { entryId: entry.id, imageIds: missingIds }, options);
  const manifestKey = `${MANIFEST_PREFIX}${userId}`;
  const manifest: Record<string, string> = readJson(storage, manifestKey, {});
  let downloaded = 0;
  for (const image of result.images || []) {
    const blob = await fetchCloudImage(String(image.url || ""), options);
    await saveImage({ id: image.imageId, blob });
    manifest[`${entry.id}:${image.imageId}`] = `${blob.size}:cloud`;
    downloaded += 1;
  }
  try { storage.setItem(manifestKey, JSON.stringify(manifest)); } catch { /* the manifest is only a cache */ }
  return downloaded;
}

export async function syncWrongBookCloudImages({
  userId,
  entries,
  getImage,
  saveImage,
  options,
  storage = globalThis.localStorage,
}: {
  userId: string;
  entries: Entry[];
  getImage: (id: string) => Promise<StoredImage>;
  saveImage: (image: { id: string; blob: Blob }) => Promise<unknown>;
  options: AuthOptions;
  storage?: Storage;
}) {
  if (options.signal?.aborted) throw options.signal.reason || new Error("Request aborted");
  await retryWrongBookCloudDeletes(userId, options, storage);

  const manifestKey = `${MANIFEST_PREFIX}${userId}`;
  const manifest: Record<string, string> = readJson(storage, manifestKey, {});
  const restoredEntryIds = new Set<string>();
  let uploaded = 0;
  let downloaded = 0;

  // 每成功一张就落盘。以前只在循环结束后写一次，中途任何一张失败（网络抖动、
  // 关页面都算）异常就冒出去，本轮已经传完的记录全部丢失，下次全量重传。
  const persist = () => {
    try {
      storage.setItem(manifestKey, JSON.stringify(manifest));
    } catch {
      // 本地存储写满时不该中断同步：manifest 只是省流量的缓存，丢了最多重传。
    }
  };

  try {
  for (const entry of entries) {
    if (options.signal?.aborted) throw options.signal.reason || new Error("Request aborted");
    const imageIds = imageIdsFor(entry);
    if (!entry?.id || imageIds.length === 0) continue;
    const localImages = await Promise.all(imageIds.map((imageId) => getImage(imageId)));
    if (options.signal?.aborted) throw options.signal.reason || new Error("Request aborted");
    const missingIds = imageIds.filter((_imageId, index) => !localImages[index]?.blob);
    if (missingIds.length) {
      const result = await request("download", { entryId: entry.id, imageIds: missingIds }, options);
      for (const image of result.images || []) {
        const blob = await fetchCloudImage(String(image.url || ""), options);
        if (options.signal?.aborted) throw options.signal.reason || new Error("Request aborted");
        await saveImage({ id: image.imageId, blob });
        manifest[`${entry.id}:${image.imageId}`] = `${blob.size}:cloud`;
        downloaded += 1;
        persist();
      }
      const stillMissing = await Promise.all(imageIds.map((imageId) => getImage(imageId)));
      if (options.signal?.aborted) throw options.signal.reason || new Error("Request aborted");
      if (stillMissing.every((image) => image?.blob)) restoredEntryIds.add(entry.id);
    }

    for (let index = 0; index < imageIds.length; index += 1) {
      const imageId = imageIds[index];
      const image = localImages[index] || (await getImage(imageId));
      if (options.signal?.aborted) throw options.signal.reason || new Error("Request aborted");
      if (!image?.blob) continue;
      const key = `${entry.id}:${imageId}`;
      const currentFingerprint = fingerprint(image);
      if (manifest[key] === currentFingerprint || manifest[key] === `${image.blob.size}:cloud`) continue;
      const compressed = await compressWrongBookImageForCloud(image.blob);
      if (options.signal?.aborted) throw options.signal.reason || new Error("Request aborted");
      const uploadedDirectly = await uploadBinary(entry.id, imageId, compressed, options);
      if (!uploadedDirectly) {
        await request(
          "upload",
          { entryId: entry.id, imageId, dataUrl: await blobAsDataUrl(compressed, options.signal) },
          options,
        );
      }
      manifest[key] = currentFingerprint;
      uploaded += 1;
      persist();
    }
  }
  } finally {
    persist();
  }
  return { uploaded, downloaded, restoredEntryIds: [...restoredEntryIds] };
}
