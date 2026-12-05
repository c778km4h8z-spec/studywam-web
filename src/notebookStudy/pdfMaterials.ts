import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import { NOTEBOOK_MATERIAL_LIMITS, type MaterialPagesDocument, type MaterialOutline } from "../../shared/notebookMaterials.ts";
import { notebookMaterialsCopy as copy } from "../copy/notebookMaterials.ts";
import { awaitWithAbort } from "../auth/sessionRequest.ts";
import { materialPdfBinaryFactory } from "./pdfBinaryResources.ts";

/** Lazy local worker: importing this module alone never downloads or parses a PDF. */
export async function openMaterialPdf(blob: Blob, signal?: AbortSignal): Promise<PDFDocumentProxy> {
  signal?.throwIfAborted();
  if (!blob.size || blob.size > NOTEBOOK_MATERIAL_LIMITS.maxFileBytes) throw new Error(copy.invalidFile);
  const [pdfjs, worker, assets] = await awaitWithAbort(Promise.all([import("pdfjs-dist/legacy/build/pdf.mjs"), import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url"), import("./pdfResourceUrls.ts")]), signal);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  const bytes = new Uint8Array(await awaitWithAbort(blob.arrayBuffer(), signal));
  signal?.throwIfAborted();
  // Own this port so cancel can terminate even while PDF.js waits for the
  // worker's setup message. Its ordinary destroy may otherwise wait forever.
  let port: Worker;
  try { port = new Worker(worker.default, { type: "module" }); }
  catch { throw new Error(copy.invalidFile); }
  let pdfWorker: ReturnType<typeof pdfjs.PDFWorker.create>;
  try { pdfWorker = pdfjs.PDFWorker.create({ port }); }
  catch { port.terminate(); throw new Error(copy.invalidFile); }
  let task: ReturnType<typeof pdfjs.getDocument>;
  try {
    task = pdfjs.getDocument({ data: bytes, enableXfa: false, worker: pdfWorker,
      stopAtErrors: true, useSystemFonts: true, disableAutoFetch: true,
      cMapPacked: true, useWorkerFetch: false, BinaryDataFactory: materialPdfBinaryFactory(assets.pdfResourceUrls, signal) });
  } catch { pdfWorker.destroy(); port.terminate(); throw new Error(copy.invalidFile); }
  const originalDestroy = task.destroy.bind(task);
  let destroyed: Promise<void> | undefined;
  const dispose = () => {
    signal?.removeEventListener("abort", cancel);
    return destroyed ||= awaitWithAbort(originalDestroy(), signal).finally(() => { pdfWorker.destroy(); port.terminate(); });
  };
  const cancel = () => { void dispose().catch(() => {}); };
  task.destroy = dispose;
  if (signal?.aborted) cancel(); else signal?.addEventListener("abort", cancel, { once: true });
  let document;
  try { document = await awaitWithAbort(task.promise, signal); signal?.throwIfAborted(); }
  catch (cause) { await dispose().catch(() => {}); if (signal?.aborted) throw cause; throw new Error(copy.invalidFile); }
  if (document.numPages > NOTEBOOK_MATERIAL_LIMITS.maxPdfPages) { await document.loadingTask.destroy(); throw new Error(copy.invalidFile); }
  return document;
}

export function extractedPdfText(items: readonly unknown[]): string {
  return items.map(value => {
    const item = value as { str?: string; hasEOL?: boolean };
    return typeof item.str === "string" ? item.str + (item.hasEOL ? "\n" : " ") : "";
  }).join("").trim();
}

async function pdfOutline(document: PDFDocumentProxy, signal?: AbortSignal): Promise<MaterialOutline[]> {
  const bookmarks = await awaitWithAbort(document.getOutline(), signal);
  if (!bookmarks) return [];
  const points: Array<{ title: string; page: number }> = [];
  const walk = async (items: NonNullable<typeof bookmarks>) => {
    for (const item of items) {
      signal?.throwIfAborted();
      const destination = typeof item.dest === "string" ? await awaitWithAbort(document.getDestination(item.dest), signal) : item.dest;
      const target = destination?.[0];
      let index: number | null = null;
      if (typeof target === "number" && Number.isSafeInteger(target)) index = target;
      else if (target && typeof target === "object" && "num" in target && "gen" in target) index = await awaitWithAbort(document.getPageIndex(target), signal).catch(cause => { if (signal?.aborted) throw cause; return null; });
      if (index !== null && index >= 0 && index < document.numPages && item.title.trim()) points.push({ title: item.title.trim().slice(0, 120), page: index + 1 });
      if (item.items?.length) await walk(item.items);
      if (points.length >= 100) break;
    }
  };
  await walk(bookmarks);
  return points.slice(0, 100).map((point, i) => ({ title: point.title, fromPage: point.page,
    toPage: Math.max(point.page, points[i + 1] ? points[i + 1].page - 1 : document.numPages) }));
}

export async function extractMaterialPdf(blob: Blob, { signal, progress }: { signal?: AbortSignal; progress?: (done: number, total: number) => void } = {}): Promise<MaterialPagesDocument> {
  const document = await openMaterialPdf(blob, signal);
  const pages: MaterialPagesDocument["pages"] = [];
  try {
    for (let number = 1; number <= document.numPages; number++) {
      signal?.throwIfAborted();
      const page = await awaitWithAbort(document.getPage(number), signal);
      try {
      const text = extractedPdfText((await awaitWithAbort(page.getTextContent(), signal)).items);
      signal?.throwIfAborted();
      if (text.length > NOTEBOOK_MATERIAL_LIMITS.maxPageTextChars) throw new Error(copy.textTooLong);
      // Sparse text layers are preserved for inspection; recognition needs a separate confirmation.
      const ready = text.replace(/\s/g, "").length >= 24;
      pages.push({ page: number, text, source: ready ? "text" : "scan", status: ready ? "ready" : "pending" });
      progress?.(number, document.numPages);
      } finally { page.cleanup(); }
    }
    return { version: 1, pages, outline: await pdfOutline(document, signal), outlineSource: "pdf" };
  } finally { await document.loadingTask.destroy(); }
}

export function parseMaterialOutline(text: string, pageCount: number): MaterialOutline[] {
  if (!text.trim()) return [];
  const rows = text.split(/\r?\n/).filter(row => row.trim());
  if (rows.length > 100) throw new Error(copy.invalidOutline);
  return rows.map(row => {
    const match = /^(.+?)\s*\|\s*(\d+)\s*-\s*(\d+)\s*$/.exec(row);
    if (!match || !match[1].trim() || match[1].trim().length > 120) throw new Error(copy.invalidOutline);
    const fromPage = Number(match[2]), toPage = Number(match[3]);
    if (fromPage < 1 || toPage < fromPage || toPage > pageCount) throw new Error(copy.invalidOutline);
    return { title: match[1].trim(), fromPage, toPage };
  });
}

export function renderMaterialPdfPage(page: PDFPageProxy, canvas: HTMLCanvasElement, maxWidth: number) {
  const base = page.getViewport({ scale: 1 });
  if (![base.width, base.height].every(value => Number.isFinite(value) && value > 0)) throw new Error(copy.invalidFile);
  const scale = Math.min(1.7, Math.max(1, maxWidth) / base.width, 2048 / base.height);
  const viewport = page.getViewport({ scale });
  // Bound canvas memory even for pathological PDF MediaBoxes on a phone.
  const maxPixels = 4_000_000;
  const ratio = Math.min(2, window.devicePixelRatio || 1, 4096 / Math.max(viewport.width, viewport.height), Math.sqrt(maxPixels / (viewport.width * viewport.height)));
  canvas.width = Math.ceil(viewport.width * ratio);
  canvas.height = Math.ceil(viewport.height * ratio);
  canvas.style.width = `${viewport.width}px`;
  canvas.style.height = `${viewport.height}px`;
  return page.render({ canvas, viewport, transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0] });
}
