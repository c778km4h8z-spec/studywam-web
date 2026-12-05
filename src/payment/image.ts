import { paymentCopy } from "../copy/payment.ts";
const MAX_PROOF_DIMENSION = 1400;
const MAX_PROOF_DATA_URL_LENGTH = 2.7 * 1024 * 1024;

export function compressPaymentProof(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!file?.type?.startsWith("image/")) {
      reject(new Error(paymentCopy.proofNotImage));
      return;
    }

    const reader = new FileReader();
    reader.onerror = () => reject(new Error(paymentCopy.proofReadFailed));
    reader.onload = () => {
      const image = new Image();
      image.onerror = () => reject(new Error(paymentCopy.proofUnreadable));
      image.onload = () => {
        let { width, height } = image;
        if (width > MAX_PROOF_DIMENSION || height > MAX_PROOF_DIMENSION) {
          const scale = MAX_PROOF_DIMENSION / Math.max(width, height);
          width = Math.round(width * scale);
          height = Math.round(height * scale);
        }

        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        // 2d 上下文在正常浏览器里一定存在；取不到时按“无法识别”失败，不抛白屏。
        const context = canvas.getContext("2d");
        if (!context) {
          reject(new Error(paymentCopy.proofUnreadable));
          return;
        }
        context.drawImage(image, 0, 0, width, height);
        const dataUrl = canvas.toDataURL("image/jpeg", 0.78);
        if (dataUrl.length > MAX_PROOF_DATA_URL_LENGTH) {
          reject(new Error(paymentCopy.proofTooLarge));
          return;
        }
        resolve(dataUrl);
      };
      image.src = reader.result as string;
    };
    reader.readAsDataURL(file);
  });
}
