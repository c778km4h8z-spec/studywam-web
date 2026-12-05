import { contentHash } from "../../shared/conversationCloud.ts";
import { NOTEBOOK_MATERIAL_LIMITS, type NotebookMaterial } from "../../shared/notebookMaterials.ts";
import { validNotebookStudyId } from "../../shared/notebookStudy.ts";
import { awaitWithAbort } from "../auth/sessionRequest.ts";
import { notebookMaterialsCopy as copy } from "../copy/notebookMaterials.ts";
import { readImageAsCompressedBase64 } from "../images/imageCompression.ts";
import type { NotebookMaterialsApi } from "./materialsApi.ts";

const imageTypes = new Set(["image/jpeg", "image/png", "image/webp"]);
export class NotebookMessageMaterialError extends Error { constructor(message: string) { super(message); this.name = "NotebookMessageMaterialError"; } }
export type NotebookMessageImage = { kind: "blob"; blob: Blob } | { kind: "data"; url: string } | { kind: "blob_url"; url: string; origin: string };
const dataImage = /^data:(image\/(?:jpeg|png|webp));base64,([a-zA-Z0-9+/]+={0,2})$/;
const inferType = (base64: string) => base64.startsWith("/9j/") ? "image/jpeg" : base64.startsWith("iVBOR") ? "image/png" : base64.startsWith("UklGR") ? "image/webp" : "";

/** Source objects stay on the existing student message. No remote URL or stored image-id is dereferenced. */
export function notebookMessageImages(message: unknown, origin = typeof window === "undefined" ? "" : window.location.origin): { images: NotebookMessageImage[]; unavailable: boolean; hasImages: boolean } {
  if (!message || typeof message !== "object" || (message as Record<string, unknown>).role !== "user") return { images: [], unavailable: false, hasImages: false };
  const value = message as Record<string, unknown>;
  const images: NotebookMessageImage[] = [], urls = new Set<string>(), blobs = new Set<Blob>();
  let hasImages = Array.isArray(value.imageIds) && value.imageIds.length > 0;
  const addUrl = (raw: unknown) => {
    if (typeof raw !== "string" || !raw) return;
    hasImages = true;
    if (urls.has(raw)) return;
    if (dataImage.test(raw) && raw.length <= NOTEBOOK_MATERIAL_LIMITS.maxFileBytes * 4 / 3 + 100) images.push({ kind: "data", url: raw });
    else if (origin && raw.startsWith(`blob:${origin}/`)) images.push({ kind: "blob_url", url: raw, origin });
    else return;
    urls.add(raw);
  };
  if (Array.isArray(value.imageObjects)) for (const raw of value.imageObjects) {
    if (!raw || typeof raw !== "object") continue;
    hasImages = true;
    const image = raw as Record<string, unknown>;
    if (image.blob instanceof Blob && imageTypes.has(image.blob.type) && image.blob.size > 0 && image.blob.size <= NOTEBOOK_MATERIAL_LIMITS.maxFileBytes) {
      if (!blobs.has(image.blob)) { images.push({ kind: "blob", blob: image.blob }); blobs.add(image.blob); }
      if (typeof image.dataUrl === "string") urls.add(image.dataUrl);
      else if (typeof image.base64 === "string") {
        const type = typeof image.mediaType === "string" && imageTypes.has(image.mediaType) ? image.mediaType : inferType(image.base64);
        if (type) urls.add(`data:${type};base64,${image.base64}`);
      }
      continue;
    }
    if (typeof image.dataUrl === "string") addUrl(image.dataUrl);
    else if (typeof image.base64 === "string") {
      const type = typeof image.mediaType === "string" && imageTypes.has(image.mediaType) ? image.mediaType : inferType(image.base64);
      if (type) addUrl(`data:${type};base64,${image.base64}`);
    }
  }
  if (Array.isArray(value.imageDataUrls)) value.imageDataUrls.forEach(addUrl);
  for (const content of [value.content, value.apiContent]) if (Array.isArray(content)) for (const raw of content) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    if (item.type === "image" && item.source && typeof item.source === "object") {
      hasImages = true;
      const source = item.source as Record<string, unknown>;
      if (source.type === "base64" && typeof source.data === "string" && typeof source.media_type === "string" && imageTypes.has(source.media_type)) addUrl(`data:${source.media_type};base64,${source.data}`);
    } else if (item.type === "image_url" && item.image_url && typeof item.image_url === "object") addUrl((item.image_url as Record<string, unknown>).url);
  }
  return { images, unavailable: hasImages && !images.length, hasImages };
}

export async function readNotebookMessageImage(source: NotebookMessageImage, signal: AbortSignal, fetchImpl: typeof fetch = fetch): Promise<Blob> {
  signal.throwIfAborted();
  let blob: Blob;
  if (source.kind === "blob") blob = source.blob;
  else if (source.kind === "data") {
    const match = dataImage.exec(source.url);
    if (!match || source.url.length > NOTEBOOK_MATERIAL_LIMITS.maxFileBytes * 4 / 3 + 100) throw new NotebookMessageMaterialError(copy.messageImageUnavailable);
    const decoded = atob(match[2]);
    blob = new Blob([Uint8Array.from(decoded, character => character.charCodeAt(0))], { type: match[1] });
  } else {
    if (!source.origin || !source.url.startsWith(`blob:${source.origin}/`)) throw new NotebookMessageMaterialError(copy.messageImageUnavailable);
    try {
      const response = await awaitWithAbort(fetchImpl(source.url, { signal, cache: "no-store" }), signal);
      if (!response.ok) throw new NotebookMessageMaterialError(copy.messageImageUnavailable);
      blob = await awaitWithAbort(response.blob(), signal);
    } catch (cause) { if (signal.aborted) throw cause; throw new NotebookMessageMaterialError(copy.messageImageUnavailable); }
  }
  signal.throwIfAborted();
  if (!imageTypes.has(blob.type) || !blob.size || blob.size > NOTEBOOK_MATERIAL_LIMITS.maxFileBytes) throw new NotebookMessageMaterialError(copy.invalidFile);
  return blob;
}

export async function saveNotebookMessageMaterial({ api, notebookId, sectionId = null, source, title, consent, signal, compress }: {
  api: NotebookMaterialsApi; notebookId: string; sectionId?: string | null; source: NotebookMessageImage; title: string; consent: boolean; signal: AbortSignal;
  compress?: (file: File) => Promise<Blob>;
}): Promise<{ material: NotebookMaterial; duplicate: boolean }> {
  if (consent !== true || !validNotebookStudyId(notebookId) || !title.trim() || Array.from(title.trim()).length > 60) throw new NotebookMessageMaterialError(copy.invalidFile);
  signal.throwIfAborted();
  const original = await readNotebookMessageImage(source, signal);
  const file = new File([original], "conversation-image", { type: original.type });
  const blob = await awaitWithAbort(compress ? compress(file) : readImageAsCompressedBase64(file).then(image => image.blob), signal);
  signal.throwIfAborted();
  if (blob.type !== "image/jpeg" || !blob.size || blob.size > NOTEBOOK_MATERIAL_LIMITS.maxFileBytes) throw new NotebookMessageMaterialError(copy.invalidFile);
  const sha256 = await awaitWithAbort(contentHash(new Uint8Array(await awaitWithAbort(blob.arrayBuffer(), signal))), signal);
  const prepared = await awaitWithAbort(api.prepare({ notebookId, sectionId, kind: "image", title: title.trim(), byteSize: blob.size, pageCount: 1, sha256, contentType: blob.type }), signal);
  signal.throwIfAborted();
  if (prepared.duplicate && prepared.material.hasPages && ["ready", "uploaded", "extracting", "failed"].includes(prepared.material.status)) return prepared;
  await awaitWithAbort(api.uploadOriginal(prepared.material, blob), signal);
  signal.throwIfAborted();
  const saved = await awaitWithAbort(api.uploadPages(prepared.material, { version: 1, outline: [], pages: [{ page: 1, text: "", source: "scan", status: "pending" }] }), signal);
  signal.throwIfAborted();
  return { material: saved.material, duplicate: prepared.duplicate };
}
