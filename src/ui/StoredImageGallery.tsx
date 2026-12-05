import { useEffect, useRef, useState } from "react";
import { readStoredImage } from "../images/imageCompression.ts";
import { ImagePreviewStrip } from "../solve/conversationParts.tsx";
import { uiCopy } from "../copy/ui.ts";

type StoredImage = {
  blob?: Blob;
};

/**
 * 这组图片现在的状态。调用方据此决定要不要给"读不出来"的反馈 ——
 * 有 imageIds 只代表**有引用**，不代表本机真的还能读到那张图。
 *
 *   unused     没有图片引用
 *   loading    正在读
 *   loaded     读到了至少一张
 *   missing    有引用，但一张都读不出来（本机已丢失 / 读取失败）
 */
export type StoredImageStatus = "unused" | "loading" | "loaded" | "missing";

type StoredImageGalleryProps = {
  imageIds?: string[];
  loadImage?: (imageId: string) => Promise<StoredImage | null>;
  label?: string;
  compact?: boolean;
  className?: string;
  /** 状态变化回调。不传就只是不反馈，行为与以前一致。 */
  onStatusChange?: (status: StoredImageStatus) => void;
};

/** Reads durable local image assets only when a record is actually visible. */
export default function StoredImageGallery({
  imageIds = [],
  loadImage,
  label = uiCopy.questionImages,
  compact = false,
  className = "",
  onStatusChange,
}: StoredImageGalleryProps) {
  const normalizedImageIds = [...new Set(
    (Array.isArray(imageIds) ? imageIds : [])
      .map((id) => String(id || "").trim())
      .filter(Boolean),
  )];
  const imageKey = normalizedImageIds.join("|");
  const loadImageRef = useRef(loadImage);
  loadImageRef.current = loadImage;
  const [loaded, setLoaded] = useState<{
    key: string;
    images: Array<{ dataUrl: string }>;
    status: StoredImageStatus;
  }>({ key: "", images: [], status: "unused" });
  const onStatusChangeRef = useRef(onStatusChange);
  onStatusChangeRef.current = onStatusChange;

  useEffect(() => {
    let cancelled = false;
    if (!imageKey || !loadImageRef.current) {
      // 没有引用：不是失败，只是这组图不存在
      setLoaded({ key: imageKey, images: [], status: "unused" });
      onStatusChangeRef.current?.("unused");
      return () => {
        cancelled = true;
      };
    }

    setLoaded({ key: imageKey, images: [], status: "loading" });
    onStatusChangeRef.current?.("loading");

    const readImages = async () => {
      const images: Array<{ dataUrl: string }> = [];
      let failed = 0;
      for (const imageId of normalizedImageIds) {
        try {
          const stored = await loadImageRef.current?.(imageId);
          if (typeof Blob === "undefined" || !(stored?.blob instanceof Blob)) {
            failed += 1;
            continue;
          }
          images.push(await readStoredImage(stored.blob));
        } catch {
          // 图片读不出来是真实状态，必须能上报给调用方，
          // 不能像以前那样静默当成"没有图片"。
          failed += 1;
        }
      }
      if (cancelled) return;
      const status: StoredImageStatus =
        images.length > 0 ? "loaded" : failed > 0 ? "missing" : "unused";
      setLoaded({ key: imageKey, images, status });
      onStatusChangeRef.current?.(status);
    };
    void readImages();

    return () => {
      cancelled = true;
    };
  }, [imageKey]);

  if (!imageKey) return null;
  const slotCount = normalizedImageIds.length;
  if (loaded.key !== imageKey) {
    if (loaded.status === "loading" || loaded.status === "unused") {
      return (
        <div className={className} aria-busy="true">
          <div className={`msc-image-preview-row${compact ? " is-compact" : ""}`}>
            {Array.from({ length: slotCount }, (_, index) => (
              <div key={`loading-${index}`} className="msc-image-add-placeholder" aria-hidden="true" />
            ))}
          </div>
        </div>
      );
    }
    return null;
  }
  if (loaded.images.length === 0) return null;
  return (
    <div className={className}>
      <ImagePreviewStrip images={loaded.images} compact={compact} label={label} />
    </div>
  );
}
