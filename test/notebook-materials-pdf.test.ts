import test from "node:test";
import assert from "node:assert/strict";
import { extractedPdfText, parseMaterialOutline, renderMaterialPdfPage } from "../src/notebookStudy/pdfMaterials.ts";

test("PDF text extraction preserves page order and explicit line boundaries", () => {
  assert.equal(extractedPdfText([{ str: "Newton", hasEOL: true }, { type: "beginMarkedContent" }, { str: "second law" }]), "Newton\nsecond law");
});

test("Manual contents cannot refer to pages outside the same material", () => {
  assert.deepEqual(parseMaterialOutline("Force | 1-3\nMotion | 4-6", 6), [
    { title: "Force", fromPage: 1, toPage: 3 }, { title: "Motion", fromPage: 4, toPage: 6 },
  ]);
  for (const invalid of ["Force | 0-2", "Force | 3-2", "Force | 1-7", "Missing page numbers"]) assert.throws(() => parseMaterialOutline(invalid, 6));
});

test("A pathological PDF MediaBox stays within a phone canvas memory budget", () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { devicePixelRatio: 4 } });
  try {
    for (const [width, height] of [[20_000, 20_000], [100, 20_000], [1_000_000, 1_000_000], [600, 800]]) {
      let rendered: any;
      const page = { getViewport: ({ scale }: { scale: number }) => ({ width: width * scale, height: height * scale }),
        render: (options: unknown) => { rendered = options; return { promise: Promise.resolve(), cancel() {} }; } };
      const canvas = { width: 0, height: 0, style: {} as Record<string, string> };
      renderMaterialPdfPage(page as any, canvas as any, 320);
      assert.ok(canvas.width * canvas.height <= 4_010_000, `${width}x${height}`);
      assert.ok(canvas.width <= 4096 && canvas.height <= 4096);
      assert.ok(rendered.viewport.width <= 320);
      assert.ok(rendered.viewport.height <= 2048);
    }
  } finally {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else delete (globalThis as any).window;
  }
});

test("Invalid PDF geometry is rejected before canvas allocation", () => {
  const page = { getViewport: () => ({ width: Infinity, height: 10 }), render: () => assert.fail("invalid geometry must not render") };
  assert.throws(() => renderMaterialPdfPage(page as any, { width: 0, height: 0, style: {} } as any, 320));
});
