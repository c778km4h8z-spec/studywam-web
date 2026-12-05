/**
 * Ported from c778km4h8z-spec/answer-paper-mcp (MIT).
 * Ink model / white eraser: Bin-H-17/passpaper (MIT), https://github.com/Bin-H-17/passpaper
 * PNG handoff inspiration: surfndev/petroglyphs-mcp (MIT), https://github.com/surfndev/petroglyphs-mcp
 * Page-image inspiration: openninoor/noteful-mcp (MIT), https://github.com/openninoor/noteful-mcp
 * No MCP service or grading bridge is included.
 */
/**
 * Paper size math shared by the widget.
 *
 * The visible frame is a fixed window the writer can drag taller. The sheet
 * inside that window grows as ink nears the bottom. Pan and zoom use a single
 * transform; input coordinates stay in the unscaled paper's CSS pixels.
 */

export const FRAME_MIN_PX = 720;
export const FRAME_MAX_PX = 3200;
export const INITIAL_PAPER_PX = 1600;
export const GROW_MARGIN_PX = 180;
export const GROW_STEP_PX = 720;
export const EXPORT_PAD_PX = 32;
export const ZOOM_MIN = 0.5;
export const ZOOM_MAX = 4;
/** Browser-safety ceiling for the scrollable sheet, not a page size. */
export const MAX_PAPER_PX = 240_000;

export function initialPaperLength(frameHeight: number): number {
  return Math.max(INITIAL_PAPER_PX, Math.round(frameHeight) + GROW_STEP_PX);
}

export function nextFrameHeight(startHeight: number, deltaY: number): number {
  const next = Math.round(startHeight + deltaY);
  return Math.min(FRAME_MAX_PX, Math.max(FRAME_MIN_PX, next));
}

/**
 * Extend the sheet when ink enters the bottom margin.
 * `current >= maxLength` stays put so the caller can tell the writer.
 */
export function grownLength(
  current: number,
  inkY: number,
  maxLength: number,
  step = GROW_STEP_PX,
  margin = GROW_MARGIN_PX,
): number {
  if (inkY <= current - margin || current >= maxLength) return current;
  return Math.min(maxLength, Math.max(current + step, Math.ceil(inkY + step)));
}

/** Keep the pen above the bottom of the visible scrollport. */
export function scrollTopForInk(
  scrollTop: number,
  viewHeight: number,
  inkY: number,
  margin = GROW_MARGIN_PX,
): number {
  const viewBottom = scrollTop + viewHeight;
  if (inkY <= viewBottom - margin) return scrollTop;
  return Math.max(0, inkY - viewHeight + margin + 80);
}

export function clientToPaper(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width?: number; height?: number },
  paper?: { width: number; height: number },
): { x: number; y: number } {
  const widthScale =
    paper && rect.width && rect.width > 0 ? paper.width / rect.width : 1;
  const heightScale =
    paper && rect.height && rect.height > 0 ? paper.height / rect.height : 1;
  return {
    x: Math.round((clientX - rect.left) * widthScale * 100) / 100,
    y: Math.round((clientY - rect.top) * heightScale * 100) / 100,
  };
}

/** Invert the view transform without measuring the changing paper height. */
export function paperPointFromView(
  clientX: number,
  clientY: number,
  view: { left: number; top: number },
  transform: { zoom: number; panX: number; panY: number },
): { x: number; y: number } {
  return clientToPaper(clientX, clientY, {
    left: view.left + transform.panX,
    top: view.top + transform.panY,
    width: transform.zoom,
    height: transform.zoom,
  }, { width: 1, height: 1 });
}

/** A pan/pinch uses its starting paper point and the current finger midpoint. */
export function panZoomFromGesture(
  zoom: number,
  pan: number,
  startFocal: number,
  focal: number,
  factor: number,
  view: number,
  content: number,
): { zoom: number; pan: number } {
  const safeZoom = zoom > 0 ? zoom : 1;
  const nextZoom = clampZoom(safeZoom * factor);
  const paperPoint = (startFocal - pan) / safeZoom;
  return {
    zoom: nextZoom,
    pan: clampPan(focal - paperPoint * nextZoom, view, content * nextZoom),
  };
}

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom));
}

/** Pan is 0 at the origin and negative once the scaled sheet is larger than the view. */
export function clampPan(pan: number, view: number, scaledContent: number): number {
  if (scaledContent <= view) return 0;
  const min = view - scaledContent;
  return Math.min(0, Math.max(min, pan));
}

/** Keep the paper point under `focal` fixed while the zoom changes. */
export function zoomAboutPoint(
  zoom: number,
  pan: number,
  focal: number,
  factor: number,
  view: number,
  content: number,
): { zoom: number; pan: number } {
  return panZoomFromGesture(zoom, pan, focal, focal, factor, view, content);
}

/** Move the pan so an ink point stays inside the visible view. */
export function revealInk(
  pan: number,
  zoom: number,
  view: number,
  ink: number,
  margin = GROW_MARGIN_PX,
): number {
  const safeZoom = zoom > 0 ? zoom : 1;
  const screen = pan + ink * safeZoom;
  const edge = Math.min(margin, Math.max(24, view / 3));
  if (screen > view - edge) return pan - (screen - (view - edge));
  if (screen < edge) return pan + (edge - screen);
  return pan;
}

/** Never shift the coordinate origin under a tip; reveal the next line on lift. */
export function panAfterInk(
  pan: number,
  zoom: number,
  view: number,
  paperLength: number,
  inkY: number,
): number {
  return clampPan(revealInk(pan, zoom, view, inkY), view, paperLength * zoom);
}

export function inkVerticalSpan(
  strokes: ReadonlyArray<{ points: ReadonlyArray<{ y: number }>; width: number }>,
  pad = EXPORT_PAD_PX,
): { originY: number; height: number } {
  let minY = Infinity;
  let maxY = 0;
  for (const stroke of strokes) {
    for (const point of stroke.points) {
      minY = Math.min(minY, point.y - stroke.width / 2);
      maxY = Math.max(maxY, point.y + stroke.width / 2);
    }
  }
  if (!Number.isFinite(minY)) return { originY: 0, height: 1 };
  const originY = Math.max(0, Math.floor(minY - pad));
  const bottom = Math.ceil(maxY + pad);
  return { originY, height: Math.max(1, bottom - originY) };
}

export function exportBitmapSize(
  cssWidth: number,
  cssHeight: number,
  maxEdge: number,
): { width: number; height: number; scale: number } {
  const width = Math.max(1, cssWidth);
  const height = Math.max(1, cssHeight);
  const long = Math.max(width, height);
  const scale = Math.min(2, maxEdge / long);
  return {
    scale,
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}
