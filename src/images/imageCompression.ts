import { rememberImagePreparation } from "./imagePreparationTiming.ts";
import { conversationCopy as cc } from "../copy/conversation.ts";
export const MAX_IMAGE_DIMENSION = 1568;
const JPEG_QUALITY = 0.82;
// Four images at this ceiling stay comfortably below Netlify's buffered 6 MB
// request limit after base64 expansion and JSON overhead. This is an internal
// adaptive-compression target, not a user-facing upload-size restriction.
export const TARGET_COMPRESSED_IMAGE_BYTES = 900 * 1024;
export const WRONG_BOOK_CLOUD_IMAGE_MAX_DIMENSION = 720;
export const WRONG_BOOK_CLOUD_IMAGE_MAX_BYTES = 900 * 1024;

export type CompressedStudyImage = {
  /** Draft-only placeholder; excluded from canonical messages and persistence. */
  preparation?: { id: string; state: "preparing" | "failed" };
  dataUrl: string;
  base64: string;
  mediaType: string;
  blob: Blob;
};

function readBlobAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(cc.imageReadFailed));
    reader.onload = () => resolve(String(reader.result || ""));
    reader.readAsDataURL(blob);
  });
}

function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onerror = () => reject(new Error(cc.imageParseFailed));
    image.onload = () => resolve(image);
    image.src = dataUrl;
  });
}

function compressCanvas(canvas: HTMLCanvasElement, quality = JPEG_QUALITY): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error(cc.imageCompressFailed))),
      "image/jpeg",
      quality
    );
  });
}

export function fitWithinMaxDimension(width: number, height: number, maxDimension: number) {
  const safeWidth = Math.max(1, Math.floor(width));
  const safeHeight = Math.max(1, Math.floor(height));
  const safeMaximum = Math.max(1, Math.floor(maxDimension));
  const scale = Math.min(1, safeMaximum / Math.max(safeWidth, safeHeight));
  return {
    width: Math.max(1, Math.round(safeWidth * scale)),
    height: Math.max(1, Math.round(safeHeight * scale)),
  };
}

/**
 * 云端错题图是跨设备识别用的轻量副本。无论本地图片原本多大，都重新编码成
 * 最长边 720 px 的 JPEG；本地 IndexedDB 中的清晰版本不会被替换。
 */
export async function compressWrongBookImageForCloud(blob: Blob): Promise<Blob> {
  if (!(blob instanceof Blob) || !blob.type.startsWith("image/")) {
    throw new Error(cc.noProblemImages);
  }
  const image = await loadImage(await readBlobAsDataUrl(blob));
  let dimensions = fitWithinMaxDimension(
    image.width,
    image.height,
    WRONG_BOOK_CLOUD_IMAGE_MAX_DIMENSION,
  );
  let quality = 0.8;
  let encoded: Blob | null = null;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const canvas = document.createElement("canvas");
    canvas.width = dimensions.width;
    canvas.height = dimensions.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error(cc.browserCantProcess);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    encoded = await compressCanvas(canvas, quality);
    if (encoded.size <= WRONG_BOOK_CLOUD_IMAGE_MAX_BYTES) return encoded;
    quality = Math.max(0.48, quality - 0.08);
    dimensions = fitWithinMaxDimension(
      Math.round(dimensions.width * 0.88),
      Math.round(dimensions.height * 0.88),
      WRONG_BOOK_CLOUD_IMAGE_MAX_DIMENSION,
    );
  }
  if (!encoded || encoded.size > WRONG_BOOK_CLOUD_IMAGE_MAX_BYTES) {
    throw new Error(cc.tooLargeForCloud);
  }
  return encoded;
}

export async function readImageAsCompressedBase64(file: File): Promise<CompressedStudyImage> {
  const preparationStarted = performance.now();
  if (!file.type.startsWith("image/")) throw new Error(cc.chooseImage);

  // Decode the original without first copying the entire camera photo to base64.
  const objectUrl = URL.createObjectURL(file);
  let image: HTMLImageElement;
  try {
    image = await loadImage(objectUrl);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
  const originalWidth = image.width;
  const originalHeight = image.height;
  const initialScale = Math.min(1, MAX_IMAGE_DIMENSION / Math.max(originalWidth, originalHeight));
  let scale = initialScale;
  let quality = JPEG_QUALITY;
  let blob: Blob | null = null;

  // Typical homework photos pass on the first encode. Detailed or noisy photos
  // are gradually reduced only as much as needed, preserving legibility while
  // ensuring a four-photo request does not get rejected before our Function runs.
  for (let attempt = 0; attempt < 7; attempt += 1) {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(originalWidth * scale));
    canvas.height = Math.max(1, Math.round(originalHeight * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error(cc.browserCantProcess);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    blob = await compressCanvas(canvas, quality);
    if (blob.size <= TARGET_COMPRESSED_IMAGE_BYTES) break;

    const sizeRatio = Math.sqrt(TARGET_COMPRESSED_IMAGE_BYTES / blob.size);
    // Scale must only decrease: a 48 MP photo already starts well below 0.45.
    scale *= Math.min(0.9, Math.max(0.72, sizeRatio));
    quality = Math.max(0.48, quality - 0.07);
  }
  if (!blob) throw new Error(cc.imageCompressFailed);
  if (blob.size > TARGET_COMPRESSED_IMAGE_BYTES) {
    throw new Error(cc.tooLargeCrop);
  }

  // toBlob 已经完成 JPEG 编码，直接读取这个 Blob；不要再调用 toDataURL 重复编码。
  const dataUrl = await readBlobAsDataUrl(blob);
  rememberImagePreparation(blob, performance.now() - preparationStarted);
  return {
    dataUrl,
    base64: dataUrl.split(",")[1] || "",
    mediaType: blob.type || "image/jpeg",
    blob,
  };
}

export async function readImagesAsCompressedBase64(
  files: Iterable<File>
): Promise<{ images: CompressedStudyImage[]; errors: string[] }> {
  const input = Array.from(files);
  const results: Array<CompressedStudyImage | string> = new Array(input.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < input.length) {
      const index = cursor++;
      try {
        results[index] = await readImageAsCompressedBase64(input[index]);
      } catch (error) {
        results[index] = error instanceof Error ? error.message : cc.imageProcessFailed;
      }
    }
  };
  // Bound decoded-camera-image memory while overlapping decode/encode work.
  // Keep input order even when later images finish first.
  await Promise.all(Array.from({ length: Math.min(2, input.length) }, worker));
  return {
    images: results.filter((result): result is CompressedStudyImage => typeof result !== "string"),
    errors: results.filter((result): result is string => typeof result === "string"),
  };
}

export async function readStoredImage(blob: Blob): Promise<CompressedStudyImage> {
  const dataUrl = await readBlobAsDataUrl(blob);
  return {
    dataUrl,
    base64: dataUrl.split(",")[1] || "",
    mediaType: blob.type || "image/jpeg",
    blob,
  };
}
