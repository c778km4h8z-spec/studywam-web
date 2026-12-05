/**
 * Stroke replay adapted from answer-paper-mcp (MIT) and PassPaper (MIT):
 * https://github.com/c778km4h8z-spec/answer-paper-mcp
 * https://github.com/Bin-H-17/passpaper
 * Page PNG idea: https://github.com/openninoor/noteful-mcp (MIT).
 * PNG handoff idea: https://github.com/surfndev/petroglyphs-mcp (MIT).
 */
import { EXPORT_MAX_EDGE, type InkStroke } from "./ink.ts";
import { exportBitmapSize, inkVerticalSpan } from "./paper-geometry.ts";

export function drawStroke(target: CanvasRenderingContext2D, stroke: InkStroke): void {
  const first = stroke.points[0];
  if (!first) return;
  target.save();
  target.lineCap = "round";
  target.lineJoin = "round";
  target.strokeStyle = stroke.eraser ? "#ffffff" : "#161616";
  target.fillStyle = target.strokeStyle;
  target.lineWidth = stroke.width;
  target.beginPath();
  if (stroke.points.length === 1) {
    target.arc(first.x, first.y, stroke.width / 2, 0, Math.PI * 2);
    target.fill();
  } else {
    target.moveTo(first.x, first.y);
    for (const point of stroke.points.slice(1)) target.lineTo(point.x, point.y);
    target.stroke();
  }
  target.restore();
}

/** Incremental drawing: one new segment of a stroke, same look as drawStroke. */
export function drawSegment(
  target: CanvasRenderingContext2D, stroke: InkStroke,
  from: { x: number; y: number }, to: { x: number; y: number },
): void {
  target.save();
  target.lineCap = "round";
  target.lineJoin = "round";
  target.strokeStyle = stroke.eraser ? "#ffffff" : "#161616";
  target.lineWidth = stroke.width;
  target.beginPath();
  target.moveTo(from.x, from.y);
  target.lineTo(to.x, to.y);
  target.stroke();
  target.restore();
}

export function replayPaper(
  target: CanvasRenderingContext2D, strokes: readonly InkStroke[],
  width: number, height: number, scale = 1, originY = 0,
): void {
  target.save();
  target.fillStyle = "#ffffff";
  target.fillRect(0, 0, width, height);
  target.scale(scale, scale);
  target.translate(0, -originY);
  for (const stroke of strokes) drawStroke(target, stroke);
  target.restore();
}

/** Fresh bitmap, replayed from vector strokes, never a screenshot of the visible canvas. */
export async function exportPaperPng(
  strokes: readonly InkStroke[], cssWidth: number,
  createCanvas: () => HTMLCanvasElement = () => document.createElement("canvas"),
): Promise<File> {
  if (!strokes.some(stroke => !stroke.eraser && stroke.points.length)) throw new Error("empty-ink");
  const span = inkVerticalSpan(strokes);
  const bitmap = exportBitmapSize(cssWidth, span.height, EXPORT_MAX_EDGE);
  const canvas = createCanvas();
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("canvas-unavailable");
  replayPaper(context, strokes, bitmap.width, bitmap.height, bitmap.scale, span.originY);
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(value => value ? resolve(value) : reject(new Error("png-export-failed")), "image/png");
  });
  return new File([blob], "handwritten-answer.png", { type: "image/png" });
}
