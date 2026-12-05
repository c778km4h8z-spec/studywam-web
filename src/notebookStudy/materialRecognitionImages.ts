import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { MATERIAL_RECOGNITION_LIMITS } from "../../shared/notebookMaterialRecognition.ts";
import { NOTEBOOK_MATERIAL_LIMITS } from "../../shared/notebookMaterials.ts";
import { awaitWithAbort } from "../auth/sessionRequest.ts";
import { notebookRecognitionCopy as copy } from "../copy/notebookMaterialRecognition.ts";
import { readImageAsCompressedBase64 } from "../images/imageCompression.ts";
import { renderMaterialPdfPage } from "./pdfMaterials.ts";

export async function prepareRecognitionImage({ pdf, image, page, signal }: {
  pdf: PDFDocumentProxy | null; image: Blob | null; page: number; signal: AbortSignal;
}): Promise<Blob> {
  signal.throwIfAborted();
  let source = image;
  if (pdf) {
    const pdfPage = await awaitWithAbort(pdf.getPage(page), signal);
    const canvas = document.createElement("canvas");
    let render: RenderTask | null = null;
    const cancel = () => render?.cancel();
    signal.addEventListener("abort", cancel, { once: true });
    try {
      signal.throwIfAborted();
      render = renderMaterialPdfPage(pdfPage, canvas, MATERIAL_RECOGNITION_LIMITS.renderWidth);
      await awaitWithAbort(render.promise, signal);
      source = await awaitWithAbort(new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => {
        if (blob) resolve(blob); else reject(new Error(copy.invalidImage));
      }, "image/jpeg", MATERIAL_RECOGNITION_LIMITS.firstJpegQuality)), signal);
    } finally {
      signal.removeEventListener("abort", cancel);
      render?.cancel();
      pdfPage.cleanup();
      canvas.width = 0; canvas.height = 0;
    }
  }
  if (!source || !source.type.startsWith("image/")) throw new Error(copy.invalidImage);
  signal.throwIfAborted();
  const result = await awaitWithAbort(readImageAsCompressedBase64(new File([source], "scan-page.jpg", { type: source.type })), signal);
  signal.throwIfAborted();
  if (result.blob.type !== "image/jpeg" || result.blob.size < 1 || result.blob.size > NOTEBOOK_MATERIAL_LIMITS.maxScanImageBytes) throw new Error(copy.invalidImage);
  return result.blob;
}
