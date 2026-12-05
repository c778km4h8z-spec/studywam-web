import test from "node:test";
import assert from "node:assert/strict";
import { materialPdfBinaryFactory } from "../src/notebookStudy/pdfBinaryResources.ts";

const resourceUrls = { cMapUrl: { "UniGB-UCS2-H.bcmap": "/assets/UniGB-UCS2-H-test.bcmap" },
  standardFontDataUrl: { "LiberationSans-Regular.ttf": "/assets/LiberationSans-Regular-test.ttf" }, wasmUrl: { "openjpeg.wasm": "/assets/openjpeg-test.wasm" } };

test("PDF resources read only explicit same-origin CMap, font and decoder assets", async () => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window"), previousFetch = globalThis.fetch;
  Object.defineProperty(globalThis, "window", { configurable: true, value: { location: { origin: "http://127.0.0.1", href: "http://127.0.0.1/notebooks/book" } } });
  const fetched: string[] = [];
  globalThis.fetch = async input => { fetched.push(String(input)); return new Response(new Uint8Array([1, 2, 3])); };
  try {
    const Factory = materialPdfBinaryFactory(resourceUrls);
    for (const [kind, filename] of [["cMapUrl", "UniGB-UCS2-H.bcmap"], ["standardFontDataUrl", "LiberationSans-Regular.ttf"], ["wasmUrl", "openjpeg.wasm"]] as const)
      assert.deepEqual(await new Factory().fetch({ kind, filename }), new Uint8Array([1, 2, 3]));
    assert.equal(fetched.length, 3);
    await assert.rejects(new Factory().fetch({ kind: "cMapUrl", filename: "../private" }));
    await assert.rejects(new Factory().fetch({ kind: "cMapUrl", filename: "constructor" }));
    const Foreign = materialPdfBinaryFactory({ ...resourceUrls, cMapUrl: { "foreign.bcmap": "https://foreign.test/map.bcmap" } });
    await assert.rejects(new Foreign().fetch({ kind: "cMapUrl", filename: "foreign.bcmap" }));
    assert.equal(fetched.length, 3);
  } finally { globalThis.fetch = previousFetch; if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow); else delete (globalThis as Record<string, unknown>).window; }
});

test("pending PDF resource fetch aborts without waiting for an uncooperative network or response body", async () => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window"), previousFetch = globalThis.fetch;
  Object.defineProperty(globalThis, "window", { configurable: true, value: { location: { origin: "http://127.0.0.1", href: "http://127.0.0.1/" } } });
  try {
    for (const stage of ["fetch", "body"]) {
      const stop = new AbortController();
      const pending = new Promise<never>(() => {});
      globalThis.fetch = async () => stage === "fetch" ? pending : { ok: true, arrayBuffer: () => pending } as unknown as Response;
      const Factory = materialPdfBinaryFactory(resourceUrls, stop.signal);
      const operation = new Factory().fetch({ kind: "cMapUrl", filename: "UniGB-UCS2-H.bcmap" });
      await Promise.resolve(); await Promise.resolve(); stop.abort();
      await assert.rejects(operation, (error: unknown) => (error as { name?: string }).name === "AbortError");
    }
  } finally { globalThis.fetch = previousFetch; if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow); else delete (globalThis as Record<string, unknown>).window; }
});
