import { useOptionalAuth } from "../auth/AuthContext.tsx";
import { useImageDraftPreparation } from "../images/useImageDraftPreparation.ts";
import { useEffect, useRef, useState } from "react";
import {
  type CompressedStudyImage,
} from "../images/imageCompression.ts";
import { solveSessionCopy } from "../copy/solveSession.ts";

/**
 * 聊天页的图片选择器。
 *
 * Phase 6 把这段外围 runtime 从 App.jsx 搬到 chat feature 下面。压缩参数、每轮
 * 张数上限、超额提示文案都原样保留：这里只换了代码的归属，没有换行为。
 *
 * 张数上限跟着套餐走（maxImagesThisTurn 由 entitlement 决定），本模块不做任何
 * 权益判断。
 */
export interface ChatImagePicker {
  busy: boolean;
  error: string;
  selectImages: (files: File[]) => Promise<void>;
  removeImage: (index: number) => void;
}

export default function useChatImagePicker({
  maxImagesThisTurn,
  getImages,
  setImages,
  scope = "",
}: {
  maxImagesThisTurn: number;
  scope?: string;
  getImages: () => CompressedStudyImage[];
  setImages: (updater: (prev: CompressedStudyImage[]) => CompressedStudyImage[]) => void;
}): ChatImagePicker {
  const auth = useOptionalAuth();
  const prepareImages = useImageDraftPreparation(auth?.user?.id, getImages(), scope);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const epoch = useRef(0);
  useEffect(() => { epoch.current++; setBusy(false); setError(""); return () => { epoch.current++; }; }, [scope, auth?.user?.id]);

  const selectImages = async (files: File[]) => {
    setError("");
    const remainingSlots = maxImagesThisTurn - getImages().length;
    if (remainingSlots <= 0) {
      setError(solveSessionCopy.imageLimit(maxImagesThisTurn));
      return;
    }
    const selectedEpoch = epoch.current;
    setBusy(true);
    try {
      const { errors, dropped, isCurrent } = await prepareImages(files, setImages, maxImagesThisTurn);
      if (!isCurrent()) return;
      if (dropped) {
        setError(solveSessionCopy.imageLimitDropped(maxImagesThisTurn));
      } else if (errors.length) {
        setError(errors[0]);
      }
    } finally {
      if (epoch.current === selectedEpoch) setBusy(false);
    }
  };

  const removeImage = (index: number) => {
    setImages((prev) => prev.filter((_, i) => i !== index));
  };

  return { busy, error, selectImages, removeImage };
}
