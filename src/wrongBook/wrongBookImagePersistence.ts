function isBlob(value: unknown): value is Blob {
  return typeof Blob !== "undefined" && value instanceof Blob;
}

/**
 * The single local gate for creating long-lived wrong-book image assets.
 * Unauthorized callers deliberately receive an empty list so their text
 * wrong-book entry can still be saved using the existing downgrade behavior.
 */
export function selectWrongBookImagesForPersistence(
  images: unknown,
  canStoreImages: boolean,
): Array<{ blob: Blob; [key: string]: unknown }> {
  if (!canStoreImages || !Array.isArray(images)) return [];
  return images.filter((image): image is { blob: Blob; [key: string]: unknown } => (
    Boolean(image)
    && typeof image === "object"
    && isBlob((image as { blob?: unknown }).blob)
  ));
}
