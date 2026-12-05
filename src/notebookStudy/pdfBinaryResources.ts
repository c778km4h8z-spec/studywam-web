import { awaitWithAbort } from "../auth/sessionRequest.ts";
import type { PdfResourceKind, PdfResourceUrls } from "./pdfResourceUrls.ts";
import { notebookMaterialsCopy as copy } from "../copy/notebookMaterials.ts";

/** PDF.js 6 uses one BinaryDataFactory for CMaps, fonts and decoders. */
export function materialPdfBinaryFactory(urls: PdfResourceUrls, signal?: AbortSignal) {
  return class MaterialPdfBinaryFactory {
    async fetch({ kind, filename }: { kind: PdfResourceKind; filename: string }): Promise<Uint8Array> {
      signal?.throwIfAborted();
      const files = urls[kind];
      const url = files && Object.hasOwn(files, filename) ? files[filename] : "";
      if (!url || new URL(url, window.location.href).origin !== window.location.origin) throw new Error(copy.invalidFile);
      const response = await awaitWithAbort(fetch(url, { signal }), signal);
      if (!response.ok) throw new Error(copy.invalidFile);
      return new Uint8Array(await awaitWithAbort(response.arrayBuffer(), signal));
    }
  };
}
