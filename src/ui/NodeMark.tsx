import { useReducedMotion } from "./usePresence.ts";
import PencilNode from "./PencilNode.tsx";
/**
 * 四态节点标记（V2 Phase 2）
 *
 * 契约 §A：状态由**形状 + 颜色 + 文字**三重编码，不允许只靠颜色表达。
 * 视觉规范见 docs/studywam-v2/DESIGN_SYSTEM.md §4。
 *
 *   ○ open    空心圆  1.5px --edge
 *   ● got_it  实心圆  --qing
 *   ◎ stuck   2.5px 朱色描边圆（Phase 4A 才会产出）
 *   ▪ break   实心方块 --ink（**永远不是朱色**）
 */
import { NODE_LABELS, type NodeState } from "./workingLineModel.ts";

type NodeMarkProps = {
  state: NodeState;
  /** 无障碍名称的补充说明，例如学生这一轮的原话摘要。 */
  context?: string;
  /** 是否渲染并排的文字标签；默认渲染（契约 §A）。 */
  showLabel?: boolean;
};

export default function NodeMark({ state, context = "", showLabel = true }: NodeMarkProps) {
  const reducedMotion = useReducedMotion();
  const label = NODE_LABELS[state] ?? NODE_LABELS.open;
  const accessibleName = context ? `${label}：${context}` : label;

  return (
    <span className={`msc-node-mark is-${state}`} data-node-state={state}>
      <span key={state} className={`msc-node-glyph paper-node-glyph${!reducedMotion && (state === "got_it" || state === "stuck") ? " msc-node-confirm" : ""}`} aria-hidden="true">
        {state === "open" ? <PencilNode /> : state === "break" ? <svg width="16" height="16" viewBox="0 0 16 16"><rect x="4" y="4" width="8" height="8" fill="var(--pencil)" /></svg> : <svg width="16" height="16" viewBox="0 0 16 16">
          <path d="M8 1.6 C11.8 1.4 14.6 4.3 14.5 8 C14.6 11.7 11.7 14.6 8 14.5 C4.3 14.6 1.4 11.7 1.5 8 C1.4 4.3 4.2 1.7 8 1.6 Z" fill={state === "got_it" ? "var(--qing)" : "var(--notebook)"} stroke={state === "got_it" ? "var(--qing)" : "var(--zhu)"} strokeWidth="1.8" />
          {state === "stuck" && <circle cx="8" cy="8" r="3.1" fill="none" stroke="var(--zhu)" strokeWidth="1.6" />}
        </svg>}
      </span>
      {showLabel ? (
        <>
          <span className="msc-node-label" aria-hidden="true">{label}</span>
          <span className="msc-visually-hidden">{accessibleName}</span>
        </>
      ) : (
        <span className="msc-visually-hidden">{accessibleName}</span>
      )}
    </span>
  );
}
