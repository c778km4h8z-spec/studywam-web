import { useEffect, useId, useRef, useState, type PointerEvent } from "react";
import { inkPadCopy as t } from "../copy/inkPad.ts";
import { ERASER_WIDTH, LIMITS, PEN_WIDTH, type InkStroke } from "./ink/ink.ts";
import { PaperInput } from "./ink/paper-input.ts";
import { clientToPaper } from "./ink/paper-geometry.ts";
import { drawSegment, drawStroke, exportPaperPng, replayPaper } from "./ink/paper-export.ts";
import "./ink/ink-pad.css";

const PAPER_WIDTH = 800;
const PAPER_HEIGHT = 1000;

type InkPadProps = {
  disabled?: boolean;
  onSelectImages: (files: File[]) => void | Promise<void>;
};

/** Inline paper keeps the question and existing attachment controls in the same view. */
export default function InkPad({ disabled = false, onSelectImages }: InkPadProps) {
  const [open, setOpen] = useState(false);
  const [eraser, setEraser] = useState(false);
  const [count, setCount] = useState(0);
  const [drawing, setDrawing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const id = useId();
  const canvas = useRef<HTMLCanvasElement>(null);
  const strokes = useRef<InkStroke[]>([]);
  const input = useRef(new PaperInput());
  const pending = useRef(false);
  const locked = disabled || saving;

  function redraw() {
    const context = canvas.current?.getContext("2d");
    if (context) replayPaper(context, strokes.current, PAPER_WIDTH, PAPER_HEIGHT);
  }
  useEffect(() => { if (open) redraw(); }, [open]);
  useEffect(() => {
    if (disabled) {
      input.current = new PaperInput();
      setDrawing(false);
    }
  }, [disabled]);

  function contact(event: Pick<PointerEvent<HTMLCanvasElement>, "clientX" | "clientY" | "pointerId" | "pointerType" | "currentTarget">) {
    const point = clientToPaper(event.clientX, event.clientY, event.currentTarget.getBoundingClientRect(),
      { width: PAPER_WIDTH, height: PAPER_HEIGHT });
    return {
      id: event.pointerId, type: event.pointerType,
      x: Math.max(0, Math.min(PAPER_WIDTH, point.x)),
      y: Math.max(0, Math.min(PAPER_HEIGHT, point.y)),
    };
  }
  function down(event: PointerEvent<HTMLCanvasElement>) {
    if (locked || (event.pointerType === "mouse" && event.button !== 0)) return;
    if (strokes.current.length >= LIMITS.maxStrokes) { setError(t.limit); return; }
    const point = contact(event);
    if (input.current.down(point) !== "draw") return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    strokes.current.push({ points: [{ x: point.x, y: point.y }], width: eraser ? ERASER_WIDTH : PEN_WIDTH, eraser });
    setCount(strokes.current.length);
    setDrawing(true);
    setError("");
    const context = canvas.current?.getContext("2d");
    const stroke = strokes.current.at(-1);
    if (context && stroke) drawStroke(context, stroke);
  }
  function move(event: PointerEvent<HTMLCanvasElement>) {
    if (locked || input.current.drawing?.id !== event.pointerId) return;
    event.preventDefault();
    const samples = event.nativeEvent.getCoalescedEvents?.() || [];
    for (const sample of samples.length ? samples : [event]) {
      const point = contact({ pointerId: event.pointerId, pointerType: event.pointerType, clientX: sample.clientX, clientY: sample.clientY, currentTarget: event.currentTarget });
      if (input.current.move(point) !== "draw") continue;
      const stroke = strokes.current.at(-1);
      if (stroke && stroke.points.length < LIMITS.maxPoints) {
        const from = stroke.points[stroke.points.length - 1]!;
        stroke.points.push({ x: point.x, y: point.y });
        const context = canvas.current?.getContext("2d");
        if (context) drawSegment(context, stroke, from, point);
      } else { setError(t.limit); input.current.up(event.pointerId); setDrawing(false); break; }
    }
  }
  function up(event: PointerEvent<HTMLCanvasElement>) {
    if (input.current.drawing?.id === event.pointerId) setDrawing(false);
    input.current.up(event.pointerId);
  }
  async function done() {
    if (locked || drawing || pending.current || !strokes.current.some(stroke => !stroke.eraser)) return;
    pending.current = true;
    setSaving(true);
    setError("");
    try {
      const file = await exportPaperPng(strokes.current, PAPER_WIDTH);
      await onSelectImages([file]);
      strokes.current = [];
      setCount(0);
      setOpen(false);
    } catch {
      setError(t.failed);
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }
  return <div className="msc-ink-pad">
    <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" disabled={locked || drawing}
      aria-expanded={open} aria-controls={id} onClick={() => setOpen(value => !value)}>{open ? t.close : t.open}</button>
    {open && <section id={id} aria-label={t.open}>
      <div className="msc-ink-tools" role="group" aria-label={t.tools}>
        <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" disabled={locked || drawing} aria-pressed={!eraser} onClick={() => setEraser(false)}>{t.pen}</button>
        <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" disabled={locked || drawing} aria-pressed={eraser} onClick={() => setEraser(true)}>{t.eraser}</button>
        <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" disabled={locked || drawing || !count} onClick={() => {
          strokes.current.pop(); setCount(strokes.current.length); redraw(); setError("");
        }}>{t.undo}</button>
        <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" disabled={locked || drawing || !count} onClick={() => {
          strokes.current = []; setCount(0); redraw(); setError("");
        }}>{t.clear}</button>
        <button type="button" className="msc-btn msc-btn-primary msc-btn-sm" disabled={locked || drawing || !count || !strokes.current.some(stroke => !stroke.eraser)} onClick={() => void done()}>{saving ? t.saving : t.done}</button>
      </div>
      <canvas ref={canvas} width={PAPER_WIDTH} height={PAPER_HEIGHT} aria-label={t.paper} aria-disabled={locked}
        onPointerDown={down} onPointerMove={move} onPointerUp={event => { move(event); up(event); }}
        onPointerCancel={up} onLostPointerCapture={up} />
      {error && <p className="msc-error-msg" role="status">{error}</p>}
    </section>}
  </div>;
}
