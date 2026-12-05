import { readStoredImage, type CompressedStudyImage } from '../images/imageCompression.ts';

/** Restore each image independently: one missing attachment must not hide the rest. */
export async function restoreRedoImages(
  imageIds: readonly string[],
  loadImage: (id: string) => Promise<{ blob?: unknown } | null>,
  decode: (blob: Blob) => Promise<CompressedStudyImage> = readStoredImage,
) {
  const results = await Promise.allSettled(imageIds.map(async id => {
    const stored = await loadImage(id);
    if (!(stored?.blob instanceof Blob)) throw new Error('redo_image_missing');
    return decode(stored.blob);
  }));
  return {
    images: results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []),
    missingCount: results.filter(result => result.status === 'rejected').length,
  };
}
