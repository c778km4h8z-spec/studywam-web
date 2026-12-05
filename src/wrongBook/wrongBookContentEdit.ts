import { wrongBookCopy } from "../copy/wrongBook.ts";
type WrongBookEntry = {
  problem?: string;
  imageId?: string | null;
  imageIds?: string[];
};

export function wrongBookEntryImageIds(entry: WrongBookEntry) {
  return entry.imageIds?.length ? entry.imageIds : entry.imageId ? [entry.imageId] : [];
}

export function prepareWrongBookContentEdit({
  entry,
  problem,
  retainedImageIds = [],
  newImageIds = [],
  canEditImages,
  maxImages = 4,
}: {
  entry: WrongBookEntry;
  problem: unknown;
  retainedImageIds?: string[];
  newImageIds?: string[];
  canEditImages: boolean;
  maxImages?: number;
}) {
  const cleanedProblem = String(problem || "").trim();
  if (!cleanedProblem) throw new Error(wrongBookCopy.problemEmpty);

  const originalImageIds = wrongBookEntryImageIds(entry);
  const kept = canEditImages
    ? [...new Set(retainedImageIds.filter((imageId) => originalImageIds.includes(imageId)))]
    : originalImageIds;
  const added = canEditImages ? [...new Set(newImageIds.filter(Boolean))] : [];
  const imageIds = [...kept, ...added];
  if (imageIds.length > maxImages) throw new Error(wrongBookCopy.tooManyImages(maxImages));

  return {
    problem: cleanedProblem,
    imageIds,
    removedImageIds: originalImageIds.filter((imageId) => !kept.includes(imageId)),
    imageChanged: canEditImages && (
      originalImageIds.length !== kept.length
      || added.length > 0
    ),
  };
}
