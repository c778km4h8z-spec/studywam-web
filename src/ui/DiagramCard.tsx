import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { meaningfulDiagramAlt } from "../../shared/diagramAlt.ts";
import { validateSpec, type DiagramFragment } from "../../shared/diagramSpec.ts";
import { buildScene, type Scene, type SceneColor } from "./diagramScene.ts";
import { diagramCopy as copy } from "../copy/diagram.ts";
import Presence, { MotionLayer } from "./Presence.tsx";
import useModalFocus from "./useModalFocus.ts";
import HandIcon from "./HandIcon.tsx";
import "./diagramCard.css";

const COLOR: Record<SceneColor, string> = {
  given: "var(--ink)",
  student: "var(--pen)",
  highlight: "var(--zhu)",
  pencil: "var(--pencil)",
  pencilText: "var(--pencil-text)",
  vellum: "var(--vellum)",
};

/** 五层顺序照设计稿：无滤镜虚线 → 铅笔笔画 → 裁切后的曲线 → 点 → 文字（文字不套滤镜）。 */
export function DiagramSvg({ scene, alt }: { scene: Scene; alt: string }) {
  const clip = useId();
  const paths = (items: Scene["strokes"]) => items.map((p, i) => (
    <path key={i} d={p.d} stroke={COLOR[p.stroke]} strokeWidth={p.sw}
      strokeDasharray={p.dash || undefined} fill={p.fill ? COLOR[p.fill] : "none"} />
  ));
  return (
    <svg viewBox={scene.viewBox} role="img" aria-label={alt}>
      <defs>
        <clipPath id={clip}>
          <rect x={scene.clip.x} y={scene.clip.y} width={scene.clip.w} height={scene.clip.h} />
        </clipPath>
      </defs>
      <g>{paths(scene.plain)}</g>
      <g filter="url(#pencil-mid)">{paths(scene.strokes)}</g>
      <g clipPath={`url(#${clip})`}><g filter="url(#pencil-mid)">{paths(scene.curves)}</g></g>
      <g>
        {scene.dots.map((p, i) => (
          <circle key={i} cx={p.cx} cy={p.cy} r={p.r} fill={COLOR[p.fill]} stroke={COLOR[p.stroke]} strokeWidth={p.sw} />
        ))}
      </g>
      <g>
        {scene.texts.map((t, i) => (
          <text key={i} x={t.x} y={t.y} fill={COLOR[t.fill]} fontSize={t.size} fontWeight={t.weight} textAnchor={t.anchor}>{t.t}</text>
        ))}
      </g>
    </svg>
  );
}

/** 图卡内容区宽度，按 10px 取整；460 以上（电脑）沿用默认画布，量不到时也用默认。 */
function measureWidth(element: HTMLElement): number | undefined {
  const style = getComputedStyle(element);
  const width = element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  if (!(width > 0) || width >= 460) return undefined;
  return Math.floor(width / 10) * 10;
}

export default function DiagramCard({ fragment, studentText, forbid, onRedraw, onSave, failedTitle }: {
  fragment: Extract<DiagramFragment, { kind: "diagram" }>;
  studentText?: string;
  forbid?: string[];
  onRedraw?: () => void;
  onSave?: () => void;
  /** Safe live title from a rejected descriptor; never changes its validation. */
  failedTitle?: string;
}) {
  const result = useMemo(
    () => fragment.closed
      ? validateSpec(fragment.json, { ...(studentText !== undefined ? { student: studentText } : {}), forbid })
      : null,
    [fragment.json, fragment.closed, studentText, forbid],
  );
  const state = !fragment.closed ? "drawing" : result?.ok ? "done" : "failed";

  // 手机上按图卡实际宽度排版，图内字号才能保持细则的像素值（R1-01 §3「可调」）。
  const figureRef = useRef<HTMLElement>(null);
  const [width, setWidth] = useState<number | undefined>(undefined);
  useLayoutEffect(() => {
    const element = figureRef.current;
    if (!element || state !== "done") return;
    setWidth(measureWidth(element));
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setWidth(measureWidth(element)));
    observer.observe(element);
    return () => observer.disconnect();
  }, [state]);

  const scene = useMemo(
    () => state === "done" && result?.spec ? buildScene(result.spec, { width }) : null,
    [state, result, width],
  );
  const failedAlt = meaningfulDiagramAlt(result?.alt);
  const title = (state === "failed" && failedTitle) || result?.spec?.title || copy.fallbackTitle;
  const [enlarged, setEnlarged] = useState(false);
  const close = () => setEnlarged(false);
  const ref = useModalFocus(enlarged, close);

  const contents = scene && result?.spec && (
    <>
      <DiagramSvg scene={scene} alt={result.spec.alt} />
      {scene.legend.length > 0 && (
        <div className="msc-diagram-legend">
          {scene.legend.map((l, i) => (
            <span key={i} data-role={l.color}><i data-dashed={l.dashed || undefined} />{l.label}</span>
          ))}
        </div>
      )}
      <figcaption className="msc-visually-hidden">{result.spec.alt}</figcaption>
    </>
  );
  const modal = enlarged && scene && (
    <MotionLayer className="msc-image-lightbox">
      <button type="button" className="msc-image-lightbox-backdrop" aria-label={copy.close} tabIndex={-1} onClick={close} />
      <section ref={ref} className="msc-image-lightbox-dialog msc-diagram-modal" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}>
        <header className="msc-image-lightbox-head">
          <span>{copy.kicker} · {title}</span>
          <button type="button" className="msc-image-lightbox-close" aria-label={copy.close} onClick={close}>
            {/* 手绘库没有「关闭」，先用已有的 ＋ 转 45°；设计补出 close 后替换。 */}
            <HandIcon name="plus" className="msc-diagram-close-icon" width={18} height={18} />
          </button>
        </header>
        <div className="msc-diagram-modal-content"><figure className="msc-diagram">{contents}</figure></div>
      </section>
    </MotionLayer>
  );
  const appRoot = typeof document !== "undefined" ? document.querySelector(".msc-app") : null;

  return (
    <>
      <figure ref={figureRef} className="msc-diagram" data-state={state}>
        <div className="msc-diagram-head">
          <span className="msc-diagram-title paper-meta">{copy.kicker} · {title}</span>
          {state === "done" && (
            <div className="msc-diagram-actions">
              <button type="button" onClick={() => setEnlarged(true)} aria-haspopup="dialog">{copy.enlarge}</button>
              {onSave && <button type="button" onClick={onSave}>{copy.save}</button>}
            </div>
          )}
        </div>
        {contents}
        {state === "drawing" && (
          <div className="msc-diagram-pending" role="status"><span>{copy.drawing}</span></div>
        )}
        {state === "failed" && (
          <div className="msc-diagram-failed">
            <strong>{failedAlt ? copy.failedWithAlt : copy.failed}</strong>
            {failedAlt && <p>{failedAlt}</p>}
            {onRedraw && <button type="button" onClick={onRedraw}>{copy.redraw}</button>}
          </div>
        )}
      </figure>
      <Presence>{modal && appRoot ? createPortal(modal, appRoot) : modal}</Presence>
    </>
  );
}
