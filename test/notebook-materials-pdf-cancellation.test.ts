import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { notebookMaterialsCopy as copy } from "../src/copy/notebookMaterials.ts";
import type { PDFDocumentProxy, PDFDocumentLoadingTask } from "pdfjs-dist";
import type * as MaterialPdf from "../src/notebookStudy/pdfMaterials.ts";

function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }
async function fixture(stage: "loading" | "text" | "sync-error" | "complete") {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const cacheDir = await mkdtemp(resolve(tmpdir(), "studywam-pdf-cancel-"));
  const key = `__materialPdfCancel_${crypto.randomUUID()}`;
  const registry = globalThis as unknown as Record<string, unknown>;
  const previousWorker = Object.getOwnPropertyDescriptor(globalThis, "Worker");
  const started = deferred<void>();
  const never = new Promise<never>(() => {});
  const counts = { ports: 0, terminated: 0, pdfWorkersDestroyed: 0, documents: 0, destroyRequested: 0, pageCleaned: 0 };
  class FakeWorker { constructor() { counts.ports++; } terminate() { counts.terminated++; } }
  Object.defineProperty(globalThis, "Worker", { configurable: true, value: FakeWorker });
  const taskValue = { promise: stage === "loading" ? never : Promise.resolve(null as unknown as PDFDocumentProxy),
    destroy: () => { counts.destroyRequested++; return stage === "complete" ? Promise.resolve() : never; } };
  const task = taskValue as unknown as PDFDocumentLoadingTask;
  const document = { numPages: 1, loadingTask: task, getOutline: async () => [], getPage: async () => ({
    getTextContent: () => { started.resolve(); return stage === "text" ? never : Promise.resolve({ items: [{ str: "A complete physics note long enough to preserve its text layer." }] }); },
    cleanup: () => { counts.pageCleaned++; },
  }) } as unknown as PDFDocumentProxy;
  if (stage !== "loading") taskValue.promise = Promise.resolve(document);
  registry[key] = { GlobalWorkerOptions: {}, PDFWorker: { create: () => ({ destroy: () => { counts.pdfWorkersDestroyed++; } }) },
    getDocument: () => { counts.documents++; if (stage === "loading") started.resolve(); if (stage === "sync-error") throw new Error("Internal controlled PDF parser failure"); return task; } };
  let vite: Awaited<ReturnType<typeof createServer>> | undefined;
  try {
    vite = await createServer({ root, configFile: false, envDir: false, cacheDir,
      server: { middlewareMode: true, hmr: false, watch: null }, appType: "custom", logLevel: "silent", optimizeDeps: { noDiscovery: true, include: [] }, ssr: { noExternal: ["pdfjs-dist"] },
      plugins: [{ name: "pdf-cancellation-io-fixture", enforce: "pre", load(id) {
        if (id.endsWith("/legacy/build/pdf.mjs")) return ["GlobalWorkerOptions", "PDFWorker", "getDocument"].map(name => `export const ${name}=globalThis[${JSON.stringify(key)}][${JSON.stringify(name)}];`).join("\n");
        if (id.endsWith("/legacy/build/pdf.worker.min.mjs?url")) return 'export default "/controlled-local-pdf-worker.mjs";';
        if (id.endsWith("/src/notebookStudy/pdfResourceUrls.ts")) return 'export const pdfResourceUrls={cMapUrl:{},standardFontDataUrl:{},wasmUrl:{}};';
      } }],
    });
    const module = await vite.ssrLoadModule("/src/notebookStudy/pdfMaterials.ts") as typeof MaterialPdf;
    return { module, counts, started: started.promise, close: async () => {
      try { await vite!.close(); } finally { delete registry[key]; await rm(cacheDir, { recursive: true, force: true });
        if (previousWorker) Object.defineProperty(globalThis, "Worker", previousWorker); else delete registry.Worker; }
    } };
  } catch (cause) { await vite?.close(); delete registry[key]; await rm(cacheDir, { recursive: true, force: true });
    if (previousWorker) Object.defineProperty(globalThis, "Worker", previousWorker); else delete registry.Worker; throw cause; }
}
async function startsPromptly(started: Promise<void>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { await Promise.race([started, new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error("Controlled PDF I/O did not start")), 1500); })]); }
  finally { if (timer) clearTimeout(timer); }
}
async function rejectsPromptly(operation: Promise<unknown>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { await assert.rejects(Promise.race([operation, new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error("Cancelled PDF did not settle")), 1500); })]),
    (cause: unknown) => (cause as { name?: string }).name === "AbortError"); }
  finally { if (timer) clearTimeout(timer); }
}

test("PDF loading cancellation terminates its owned port when both loading and ordinary destroy remain pending", async () => {
  const f = await fixture("loading"), stop = new AbortController();
  try { const loading = f.module.openMaterialPdf(new Blob(["controlled PDF"]), stop.signal); void loading.catch(() => {}); await startsPromptly(f.started); stop.abort(); await rejectsPromptly(loading);
    assert.equal(f.counts.documents, 1); assert.equal(f.counts.destroyRequested, 1); assert.equal(f.counts.terminated, 1); assert.equal(f.counts.pdfWorkersDestroyed, 1); }
  finally { await f.close(); }
});

test("PDF text cancellation cleans the current page and owned worker even when ordinary destroy never resolves", async () => {
  const f = await fixture("text"), stop = new AbortController();
  try { const extraction = f.module.extractMaterialPdf(new Blob(["controlled PDF"]), { signal: stop.signal }); void extraction.catch(() => {}); await startsPromptly(f.started); stop.abort(); await rejectsPromptly(extraction);
    assert.equal(f.counts.pageCleaned, 1); assert.equal(f.counts.destroyRequested, 1); assert.equal(f.counts.terminated, 1); }
  finally { await f.close(); }
});

test("a synchronous PDF document construction failure cleans its port and uses the localized file error", async () => {
  const f = await fixture("sync-error");
  try { await assert.rejects(f.module.openMaterialPdf(new Blob(["controlled PDF"])), { message: copy.invalidFile });
    assert.equal(f.counts.ports, 1); assert.equal(f.counts.terminated, 1); assert.equal(f.counts.pdfWorkersDestroyed, 1); }
  finally { await f.close(); }
});

test("a pre-cancelled PDF never creates a worker or document", async () => {
  const f = await fixture("loading"), stop = new AbortController(); stop.abort();
  try { await rejectsPromptly(f.module.openMaterialPdf(new Blob(["controlled PDF"]), stop.signal)); assert.equal(f.counts.ports, 0); assert.equal(f.counts.documents, 0); }
  finally { await f.close(); }
});

test("successful PDF extraction still disposes its page, loading task and owned port once", async () => {
  const f = await fixture("complete");
  try { const result = await f.module.extractMaterialPdf(new Blob(["controlled PDF"])); assert.equal(result.pages[0].status, "ready");
    assert.equal(f.counts.pageCleaned, 1); assert.equal(f.counts.destroyRequested, 1); assert.equal(f.counts.terminated, 1); assert.equal(f.counts.pdfWorkersDestroyed, 1); }
  finally { await f.close(); }
});
