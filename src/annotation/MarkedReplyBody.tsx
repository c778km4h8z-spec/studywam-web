import { useState, type ReactNode } from "react";
import { splitMarkedReply, MARKS_FENCE } from "../../shared/annotationMarks.ts";
import { annotationMarksCopy as copy } from "../copy/annotationMarks.ts";
import { useActiveMark } from "./markLink.ts";
import MarkActions from "./MarkActions.tsx";
import type { ReplyMarks } from "./transcriptMarks.ts";
import "./marks.css";

const FENCE_HEAD = "```" + MARKS_FENCE;

/** 流式刚开头、代码块的开头还没写完整时（例如只到 "```stu"），什么都不显示。 */
export function isFenceHeadPrefix(text: string): boolean {
  const head = text.trimStart();
  return head.length > 0 && head.length < FENCE_HEAD.length + 1 && FENCE_HEAD.startsWith(head.replace(/\n$/, ""));
}

/** 段落里的图表标签必须成对，否则按段拆开会把一张图劈成两半：这种情况整段一起渲染。 */
const diagramBalanced = (text: string) => (text.match(/<diagram>/g)?.length ?? 0) === (text.match(/<\/diagram>/g)?.length ?? 0);

/**
 * 带批改的老师回复：去掉开头的 study-marks 代码块和段首的 [[mark:N]]。
 * 开关打开且这条回复的批改有效时，每段前面放编号圆点（红 = 错 / 漏，蓝 = 对），与纸上那一处互相高亮，点一下打开这一处的操作；
 * 学生订正对了 / 老师撤回后，圆点和段落跟着变（D1-4）。否则只是去掉标记后照常显示（开关关着时学生也看不到 JSON）。
 */
export default function MarkedReplyBody({ text, entry, enabled, replyKey, renderText, onSend }: {
  text: string;
  entry: ReplyMarks | undefined;
  enabled: boolean;
  replyKey: string;
  renderText: (text: string) => ReactNode;
  onSend?: (text: string) => void;
}) {
  const [active, setActive] = useActiveMark(replyKey);
  const [opened, setOpened] = useState<{ id: number; anchor: HTMLElement } | null>(null);
  if (isFenceHeadPrefix(text)) return null;
  const split = splitMarkedReply(text);
  const paragraphs = split.paragraphs;
  const plain = paragraphs.map(p => p.text).join("\n\n");
  const marks = enabled && entry ? new Map(entry.marks.map(mark => [mark.id, mark])) : null;
  if (!marks || !entry || !paragraphs.every(p => diagramBalanced(p.text))) return plain ? <>{renderText(plain)}</> : null;
  return (
    <div className="msc-marked-reply">
      {paragraphs.map((p, i) => {
        const mark = p.ref !== null ? marks.get(p.ref) : undefined;
        if (!mark) return <div key={i} className="msc-marked-para">{renderText(p.text)}</div>;
        const resolution = entry.resolutions[mark.id];
        const tone = resolution === "fixed" ? "is-pen" : resolution === "retracted" ? "is-muted" : mark.tone === "pen" ? "is-pen" : "is-zhu";
        const lit = active === mark.id && resolution !== "retracted";
        return (
          <div key={i} className={`msc-marked-para is-ref ${tone}${mark.main ? " is-main" : ""}${lit ? " is-lit" : ""}${resolution === "retracted" ? " is-retracted" : ""}`}
            data-mark-ref={mark.id} tabIndex={0} role="button" aria-haspopup="dialog" aria-expanded={opened?.id === mark.id}
            onMouseEnter={() => setActive(mark.id)} onMouseLeave={() => setActive(null)}
            onFocus={() => setActive(mark.id)} onBlur={() => setActive(null)}
            onClick={event => { if (!(event.target as HTMLElement).closest("a, button")) setOpened({ id: mark.id, anchor: event.currentTarget }); }}
            onKeyDown={event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setOpened({ id: mark.id, anchor: event.currentTarget }); } }}>
            <span className={`msc-mark-dot ${tone}`} aria-hidden="true">{mark.id}</span>
            <span className="msc-visually-hidden">{copy.paragraphRef(mark.id)}</span>
            <div className="msc-marked-para-text">
              {resolution === "fixed" || resolution === "retracted"
                ? <span className={`msc-marked-para-state ${tone}`}>{resolution === "fixed" ? copy.fixed : copy.retracted}</span> : null}
              {renderText(p.text)}
            </div>
          </div>
        );
      })}
      {opened && <MarkActions entry={entry} markId={opened.id} anchor={opened.anchor} onSend={onSend} onClose={() => setOpened(null)} />}
    </div>
  );
}
