import assert from "node:assert/strict";
import test from "node:test";
import { drawSegment, drawStroke, exportPaperPng } from "../src/solve/ink/paper-export.ts";
import { EXPORT_MAX_EDGE, type InkStroke } from "../src/solve/ink/ink.ts";

function fixture() {
  const calls: Array<[string, ...unknown[]]> = [];
  const context = new Proxy({} as CanvasRenderingContext2D, {
    get: (_target, key) => (...args: unknown[]) => { calls.push([String(key), ...args]); },
    set: (_target, key, value) => { calls.push([String(key), value]); return true; },
  });
  const canvas = { width: 0, height: 0, getContext: () => context,
    toBlob: (callback: BlobCallback, type: string) => callback(new Blob(["PNG"], { type })),
  } as unknown as HTMLCanvasElement;
  return { canvas, context, calls };
}
const ink: InkStroke[] = [
  { points: [{ x: 10, y: 100 }, { x: 40, y: 1900 }], width: 3, eraser: false },
  { points: [{ x: 40, y: 1800 }], width: 28, eraser: true },
];

test("PNG export replays strokes onto a fresh white bitmap, crops ink and caps the long edge", async () => {
  const f = fixture();
  const file = await exportPaperPng(ink, 800, () => f.canvas);
  assert.equal(file.type, "image/png");
  assert.equal(file.name, "handwritten-answer.png");
  assert.equal(await file.text(), "PNG");
  assert.equal(Math.max(f.canvas.width, f.canvas.height), EXPORT_MAX_EDGE);
  assert.ok(f.calls.some(([name, color]) => name === "fillStyle" && color === "#ffffff"));
  assert.ok(f.calls.some(([name, color]) => name === "strokeStyle" && color === "#161616"));
  assert.ok(f.calls.some(([name, color]) => name === "strokeStyle" && color === "#ffffff"));
  assert.ok(f.calls.some(([name, x, y]) => name === "lineTo" && x === 40 && y === 1900));
  assert.ok(f.calls.some(([name, , y]) => name === "translate" && Number(y) < 0));
});

test("a tap paints a dot and empty strokes do not paint", () => {
  const f = fixture();
  drawStroke(f.context, { points: [], width: 3, eraser: false });
  assert.equal(f.calls.length, 0);
  drawStroke(f.context, { points: [{ x: 12, y: 34 }], width: 3, eraser: false });
  assert.deepEqual(f.calls.find(([name]) => name === "arc"), ["arc", 12, 34, 1.5, 0, Math.PI * 2]);
});

test("drawSegment paints one round segment with pen or eraser style and restores state", () => {
  const pen = fixture();
  drawSegment(pen.context, { points: [], width: 3, eraser: false }, { x: 1, y: 2 }, { x: 3, y: 4 });
  const names = pen.calls.map(([name]) => name);
  assert.deepEqual(names.filter(name => ["save", "moveTo", "lineTo", "stroke", "restore"].includes(name)),
    ["save", "moveTo", "lineTo", "stroke", "restore"]);
  assert.deepEqual(pen.calls.find(([name]) => name === "moveTo"), ["moveTo", 1, 2]);
  assert.deepEqual(pen.calls.find(([name]) => name === "lineTo"), ["lineTo", 3, 4]);
  assert.deepEqual(pen.calls.find(([name]) => name === "strokeStyle"), ["strokeStyle", "#161616"]);
  assert.deepEqual(pen.calls.find(([name]) => name === "lineWidth"), ["lineWidth", 3]);
  assert.deepEqual(pen.calls.find(([name]) => name === "lineCap"), ["lineCap", "round"]);
  assert.deepEqual(pen.calls.find(([name]) => name === "lineJoin"), ["lineJoin", "round"]);
  const eraser = fixture();
  drawSegment(eraser.context, { points: [], width: 28, eraser: true }, { x: 0, y: 0 }, { x: 5, y: 5 });
  assert.deepEqual(eraser.calls.find(([name]) => name === "strokeStyle"), ["strokeStyle", "#ffffff"]);
  assert.deepEqual(eraser.calls.find(([name]) => name === "lineWidth"), ["lineWidth", 28]);
});

test("empty / eraser-only ink and failed canvas exports reject instead of adding an attachment", async () => {
  await assert.rejects(exportPaperPng([], 800), /empty-ink/);
  await assert.rejects(exportPaperPng([ink[1]!], 800), /empty-ink/);
  const f = fixture();
  f.canvas.getContext = (() => null) as typeof f.canvas.getContext;
  await assert.rejects(exportPaperPng(ink, 800, () => f.canvas), /canvas-unavailable/);
  const g = fixture();
  g.canvas.toBlob = callback => callback(null);
  await assert.rejects(exportPaperPng(ink, 800, () => g.canvas), /png-export-failed/);
});
