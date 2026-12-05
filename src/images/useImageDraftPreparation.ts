import { rememberSelectedStudyImage } from "./studyImagePreupload.ts";
import { useEffect, useRef } from "react";
import { readImageAsCompressedBase64, type CompressedStudyImage } from "./imageCompression.ts";
import { studyImageUploadCopy as copy } from "../copy/studyImageUpload.ts";
type Setter = (updater: (images: CompressedStudyImage[]) => CompressedStudyImage[]) => void;
type Resource = { id: string; url: string; cancelled: boolean; release: () => void };
const retries = new WeakMap<object, () => void>();
export const isUnpreparedImage = (image: { preparation?: unknown; base64?: string }) => Boolean(image.preparation || !image.base64);
export const hasUnpreparedImages = (images: readonly { preparation?: unknown; base64?: string }[]) => images.some(isUnpreparedImage);
export const retryImagePreparation = (image: object) => retries.get(image)?.();
/** Transient placeholders are draft UI only. Senders and persisted draft projections reject/filter them. */
export function useImageDraftPreparation(owner: string | undefined, images: CompressedStudyImage[], scope = "") {
  const generation = useRef(0), binding = useRef(`${owner}:${scope}`), alive = useRef(true);
  const owned = useRef(new Set<Resource>()), latest = useRef(images);
  latest.current = images;
  const clear = () => { for (const resource of owned.current) resource.release(); };
  if (binding.current !== `${owner}:${scope}`) { binding.current = `${owner}:${scope}`; generation.current++; clear(); }
  useEffect(() => {
    const ids = new Set(latest.current.map(image => image.preparation?.id));
    for (const resource of owned.current) if (!ids.has(resource.id)) resource.release();
  }, [images]);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; generation.current++; clear(); };
  }, []);
  return async (files: File[], setImages: Setter, limit: number, belongs: () => boolean = () => true) => {
    const stamp = generation.current;
    const current = () => alive.current && generation.current === stamp && binding.current === `${owner}:${scope}` && belongs();
    if (!current()) return { errors: [] as string[], dropped: false, isCurrent: current };
    const selected = files.slice(0, Math.max(0, limit - latest.current.length));
    const failures: Array<{ message: string; resource: Resource }> = [];
    const placeholders = selected.map(file => {
      const dataUrl = URL.createObjectURL(file), id = crypto.randomUUID();
      const resource: Resource = { id, url: dataUrl, cancelled: false, release: () => {
        if (resource.cancelled) return;
        resource.cancelled = true; URL.revokeObjectURL(dataUrl); owned.current.delete(resource);
      } };
      owned.current.add(resource);
      return { dataUrl, base64: "", mediaType: file.type, blob: file,
        preparation: { id, state: "preparing" as "preparing" | "failed" } };
    });
    latest.current = [...latest.current, ...placeholders];
    setImages(previous => current() ? [...previous, ...placeholders] : previous);
    const prepare = async (placeholder: CompressedStudyImage, file: File): Promise<void> => {
      const resource = [...owned.current].find(item => item.id === placeholder.preparation!.id);
      const present = () => current() && resource?.cancelled === false;
      if (!resource || !present()) return;
      placeholder.preparation!.state = "preparing";
      const replace = (next: CompressedStudyImage) => {
        const updater = (previous: CompressedStudyImage[]) => current() ? previous.map(image => image.preparation?.id === placeholder.preparation!.id ? next : image) : previous;
        latest.current = updater(latest.current); setImages(updater);
      };
      replace({ ...placeholder });
      try {
        const compressed = await readImageAsCompressedBase64(file);
        if (!present()) return;
        rememberSelectedStudyImage(compressed, owner);
        replace(compressed); resource.release();
      } catch (error) {
        if (!present()) return;
        failures.push({ message: error instanceof Error ? error.message : copy.failed, resource });
        placeholder.preparation!.state = "failed";
        const failed = { ...placeholder };
        retries.set(failed, () => { void prepare(placeholder, file); }); replace(failed);
      } finally { if (!current()) resource.release(); }
    };
    let cursor = 0;
    await Promise.all(Array.from({ length: Math.min(2, selected.length) }, async () => {
      while (cursor < selected.length) { const i = cursor++; await prepare(placeholders[i], selected[i]); }
    }));
    return { errors: current() ? failures.filter(f => !f.resource.cancelled).map(f => f.message) : [], dropped: selected.length < files.length, isCurrent: current };
  };
}
