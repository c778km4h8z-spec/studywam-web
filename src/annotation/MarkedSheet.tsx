import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { caretOffset, type StudentMark } from "../../shared/annotationMarks.ts";
import { annotationMarksCopy as copy } from "../copy/annotationMarks.ts";
import { containsMathSyntax, renderRichTextHtml } from "../ui/mathText.ts";
import { ensureKatexCssLoaded } from "../ui/katexCss.ts";
import { layoutMarks, type LayoutMarkInput, type LayoutResult } from "./markLayout.ts";
import { pathFromPoints, type Box } from "./markShapes.ts";
import { useActiveMark } from "./markLink.ts";
import MarkActions from "./MarkActions.tsx";
import type { ReplyMarks } from "./transcriptMarks.ts";
import "./marks.css";

/**
 * 被老师批改过的那条学生消息：画成一张横线作业纸，批改画在纸上（docs/POLISH_2026-10-31_PLAN.md §6）。
 * - 所有批改一次排好位置（layoutMarks），只显示老师已经讲到的那几处；新讲到的一处逐笔画出。
 * - 位置由真实 DOM 量出来：逐字取框（跳过 KaTeX 的隐藏 MathML），被批的片段取每行的框，插入点用零宽锚点。
 * - 字体加载完、纸的宽度变化时重排；流式中只在批改清单变化时重排，不跟着每个字重排。
 */

const FORMULA = /\$\$[\s\S]*?\$\$|\$(?:\\.|[^$\n])+\$|\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]/g;

type Segment = { start: number; end: number; ids: number[] };

/** 按批改的起止和插入点切段；公式整体不拆（边界落在公式里时挪到公式外）。 */
export function sheetSegments(text: string, marks: readonly StudentMark[]): { segments: Segment[]; carets: Map<number, number[]> } {
  const formulas = [...text.matchAll(FORMULA)].map(m => ({ start: m.index!, end: m.index! + m[0].length }));
  const insideFormula = (pos: number) => formulas.some(f => pos > f.start && pos < f.end);
  const boundaries = new Set([0, text.length]);
  const carets = new Map<number, number[]>();
  for (const mark of marks) {
    const at = caretOffset(mark);
    if (at !== null) {
      const pos = insideFormula(at) ? formulas.find(f => at > f.start && at < f.end)!.end : at;
      boundaries.add(pos); carets.set(pos, [...(carets.get(pos) ?? []), mark.id]);
    } else { boundaries.add(mark.start); boundaries.add(mark.end); }
  }
  for (const f of formulas) { boundaries.add(f.start); boundaries.add(f.end); }
  const ordered = [...boundaries].filter(pos => pos >= 0 && pos <= text.length && !insideFormula(pos)).sort((a, b) => a - b);
  const segments = ordered.slice(0, -1).map((start, i) => {
    const end = ordered[i + 1];
    return { start, end, ids: marks.filter(m => caretOffset(m) === null && m.start < end && m.end > start).map(m => m.id) };
  }).filter(s => s.end > s.start);
  return { segments, carets };
}

function SegmentText({ text }: { text: string }) {
  if (!containsMathSyntax(text)) return <>{text}</>;
  ensureKatexCssLoaded();
  return <span className="msc-mark-math" dangerouslySetInnerHTML={{ __html: renderRichTextHtml(text) }} />;
}

const SHRINK = 2;
function glyphBoxes(root: Element, origin: DOMRect): Box[] {
  const out: Box[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: node => (node.parentElement?.closest(".katex-mathml") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  const range = document.createRange();
  while (walker.nextNode()) {
    const node = walker.currentNode as Text, value = node.nodeValue ?? "";
    for (let i = 0; i < value.length; i++) {
      if (/\s/.test(value[i])) continue;
      range.setStart(node, i); range.setEnd(node, i + 1);
      const b = range.getBoundingClientRect();
      if (b.width && b.height) out.push({ l: b.left - origin.left, r: b.right - origin.left, t: b.top - origin.top + SHRINK, b: b.bottom - origin.top - SHRINK });
    }
  }
  return out;
}

/** 一处批改在每一行上的框：把它所有片段的行框按行合并。 */
function lineBoxes(elements: Element[], origin: DOMRect): Box[] {
  const rects = elements.flatMap(el => [...el.getClientRects()]).filter(r => r.width > 0)
    .map(r => ({ l: r.left - origin.left, r: r.right - origin.left, t: r.top - origin.top, b: r.bottom - origin.top }))
    .sort((a, b) => a.t - b.t || a.l - b.l);
  const lines: Box[] = [];
  for (const r of rects) {
    const last = lines[lines.length - 1];
    if (last && Math.abs((last.t + last.b) / 2 - (r.t + r.b) / 2) < 6) { last.l = Math.min(last.l, r.l); last.r = Math.max(last.r, r.r); last.t = Math.min(last.t, r.t); last.b = Math.max(last.b, r.b); }
    else lines.push({ ...r });
  }
  return lines;
}

const hashSeed = (key: string) => { let h = 7; for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) | 0; return h >>> 0; };
const reducedMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/** 老师重看后的样子：订正对了 → 打叉变打勾、整处变蓝；老师撤回 → 不画。 */
export function displayedMarks(marks: readonly StudentMark[], resolutions: ReplyMarks["resolutions"]): StudentMark[] {
  return marks.filter(m => resolutions[m.id] !== "retracted").map(m => resolutions[m.id] === "fixed"
    ? { ...m, kind: m.kind === "cross" ? "tick" : m.kind, tone: "pen" as const }
    : m);
}

export default function MarkedSheet({ text, entry, onSend }: {
  text: string;
  entry: ReplyMarks;
  onSend?: (text: string) => void;
}) {
  const { revealed, replyKey } = entry;
  const marks = useMemo(() => displayedMarks(entry.marks, entry.resolutions), [entry.marks, entry.resolutions]);
  const [opened, setOpened] = useState<{ id: number; anchor: HTMLElement } | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const paperRef = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<LayoutResult | null>(null);
  const [active, setActive] = useActiveMark(replyKey);
  const { segments, carets } = useMemo(() => sheetSegments(text, marks), [text, marks]);
  const marksKey = useMemo(() => JSON.stringify(marks), [marks]);
  const byId = useMemo(() => new Map(marks.map(m => [m.id, m])), [marks]);
  const circles = useMemo(() => new Set(marks.filter(m => m.kind === "circle").map(m => m.id)), [marks]);

  // 第一次画出来时已经讲到的那几处不做动画（历史记录、刷新后）；之后新讲到的、刚订正对的逐笔画出。
  const drawKey = (id: number) => `${id}:${byId.get(id)?.kind}:${byId.get(id)?.tone}`;
  const seen = useRef<Set<string> | null>(null);
  if (seen.current === null) seen.current = new Set(revealed.map(drawKey));
  const animating = revealed.filter(id => byId.has(id) && !seen.current!.has(drawKey(id)));
  useEffect(() => { animating.forEach(id => seen.current!.add(drawKey(id))); });

  useLayoutEffect(() => {
    const wrap = wrapRef.current, paper = paperRef.current;
    if (!wrap || !paper) return;
    let frame = 0, lastWidth = -1;
    const measure = () => {
      const origin = wrap.getBoundingClientRect();
      if (!origin.width) return;
      const pr = paper.getBoundingClientRect();
      const inputs: LayoutMarkInput[] = [];
      for (const mark of marks) {
        const at = caretOffset(mark);
        if (at !== null) {
          const anchor = paper.querySelector(`[data-mark-caret~="${mark.id}"]`);
          const r = anchor?.getBoundingClientRect();
          if (!r) continue;
          inputs.push({ id: mark.id, kind: mark.kind, main: mark.main, insert: mark.insert, rects: [{ l: r.left - origin.left, r: r.left - origin.left, t: r.top - origin.top, b: r.bottom - origin.top }] });
        } else {
          const rects = lineBoxes([...paper.querySelectorAll(`[data-mark-ids~="${mark.id}"]`)], origin);
          if (rects.length) inputs.push({ id: mark.id, kind: mark.kind, main: mark.main, rects });
        }
      }
      const probe = document.createElement("span");
      probe.className = "msc-mark-insert"; probe.style.visibility = "hidden"; probe.style.position = "absolute";
      wrap.appendChild(probe);
      const measureInsert = (value: string, fontSize: number) => {
        probe.style.fontSize = `${fontSize}px`; probe.textContent = value;
        const b = probe.getBoundingClientRect();
        return { w: b.width, h: b.height };
      };
      const result = layoutMarks({
        glyphs: glyphBoxes(paper, origin),
        bounds: { l: pr.left - origin.left + 3, r: pr.right - origin.left - 3, t: pr.top - origin.top + 3, b: pr.bottom - origin.top - 3 },
        marks: inputs, measureInsert, seed: hashSeed(replyKey),
      });
      probe.remove();
      setLayout(result);
    };
    const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(measure); };
    measure();
    void document.fonts?.ready.then(schedule);
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(entries => {
      const width = entries[0]?.contentRect.width ?? -1;
      if (Math.abs(width - lastWidth) < 1) return;
      lastWidth = width; schedule();
    }) : null;
    observer?.observe(paper);
    return () => { cancelAnimationFrame(frame); observer?.disconnect(); };
    // marksKey 代替 marks 本身：流式中解析出的新数组内容不变时不重排。
  }, [text, marksKey, replyKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const shown = new Set(revealed);
  const motion = !reducedMotion();
  const body: ReactNode[] = [];
  let group: { id: number; children: ReactNode[] } | null = null;
  const flush = () => { if (group) { body.push(<span key={`g${group.id}`} className="msc-mark-nowrap">{group.children}</span>); group = null; } };
  const anchors = (pos: number) => (carets.get(pos) ?? []).map(id => <span key={`c${id}`} className="msc-mark-anchor" data-mark-caret={String(id)} aria-hidden="true" />);
  for (const seg of segments) {
    const caretNodes = anchors(seg.start);
    const lit = seg.ids.some(id => id === active && shown.has(id));
    const tone = seg.ids.map(id => byId.get(id)?.tone).find(Boolean);
    const node = (
      <span key={seg.start} data-mark-ids={seg.ids.length ? seg.ids.join(" ") : undefined}
        className={seg.ids.length ? `msc-mark-target${lit ? ` is-lit is-${tone}` : ""}` : undefined}
        onMouseEnter={seg.ids.length ? () => setActive(seg.ids.find(id => shown.has(id)) ?? null) : undefined}
        onMouseLeave={seg.ids.length ? () => setActive(null) : undefined}
        onClick={seg.ids.length ? event => { const id = seg.ids.find(i => shown.has(i)); if (id !== undefined) setOpened({ id, anchor: event.currentTarget }); } : undefined}>
        <SegmentText text={text.slice(seg.start, seg.end)} />
      </span>
    );
    const circle = seg.ids.find(id => circles.has(id));
    if (circle !== undefined) {
      if (group && group.id !== circle) flush();
      if (!group) group = { id: circle, children: [] };
      group.children.push(...caretNodes, node);
    } else { flush(); body.push(...caretNodes, node); }
  }
  flush();
  body.push(...anchors(text.length));

  return (
    <div className="msc-marked-sheet" ref={wrapRef} role="group" aria-label={copy.sheetLabel}>
      <div className="msc-marked-paper" ref={paperRef}>{body}</div>
      {layout && (
        <svg className="msc-mark-overlay" aria-hidden="true">
          {layout.marks.filter(m => shown.has(m.id)).map(m => {
            const mark = byId.get(m.id)!;
            const draw = motion && animating.includes(m.id);
            const strokes = [...m.strokes, ...(m.tick?.strokes ?? [])];
            return (
              <g key={m.id} className={`msc-mark-strokes is-${mark.tone}${active === m.id ? " is-lit" : ""}`}>
                {strokes.map((points, i) => (
                  <path key={i} d={pathFromPoints(points)} pathLength={1} strokeWidth={m.strokeWidth} data-part={i < m.strokes.length ? "line" : "tick"}
                    className={draw ? "is-drawing" : undefined}
                    style={draw ? { animationDelay: `${(i < m.strokes.length ? 0 : 0.25 + (i - m.strokes.length) * 0.18) + i * 0.05}s` } : undefined} />
                ))}
              </g>
            );
          })}
        </svg>
      )}
      {layout?.marks.filter(m => shown.has(m.id)).map(m => {
        const mark = byId.get(m.id)!;
        return (
          <span key={m.id}>
            {m.insert && (
              <span className={`msc-mark-insert is-${mark.tone}${motion && animating.includes(m.id) ? " is-appearing" : ""}`} aria-hidden="true"
                style={{ left: m.insert.box.l, top: m.insert.box.t, fontSize: m.insert.fontSize }}>{mark.insert}</span>
            )}
            {m.badge && (
              <button type="button" className={`msc-mark-badge is-${mark.tone}${active === m.id ? " is-lit" : ""}${motion && animating.includes(m.id) ? " is-appearing" : ""}`}
                style={{ left: m.badge.l, top: m.badge.t }} aria-label={copy.badge(m.id, mark.tone === "zhu")}
                aria-haspopup="dialog" aria-expanded={opened?.id === m.id}
                onClick={event => setOpened({ id: m.id, anchor: event.currentTarget })}
                onMouseEnter={() => setActive(m.id)} onMouseLeave={() => setActive(null)}
                onFocus={() => setActive(m.id)} onBlur={() => setActive(null)}>{m.id}</button>
            )}
          </span>
        );
      })}
      {opened && <MarkActions entry={entry} markId={opened.id} anchor={opened.anchor} onSend={onSend} onClose={() => setOpened(null)} />}
    </div>
  );
}
