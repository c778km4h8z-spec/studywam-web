import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { learnerActionText, markEffect, type StudentMark } from "../../shared/annotationMarks.ts";
import { annotationMarksCopy as copy } from "../copy/annotationMarks.ts";
import { requestSideQuestion, sideQuestionAvailable } from "../sideChat/sideQuestion.ts";
import type { ReplyMarks } from "./transcriptMarks.ts";

/**
 * 点开一处批改（D1-4）：这一处是什么、记进哪里，以及
 * 「订正这里」（只对红色、还没定论的）、「这处为什么？」（有旁支就开旁支，没有就在主对话里问）、「我不同意」、「知道了」。
 * 订正与不同意以 [[fix:N]] / [[dispute:N]] 开头作为学生消息发出，老师重看后用 resolve 给结论（见 shared/annotationMarks.ts）。
 */
export function verdictLabel(mark: StudentMark): string {
  if (mark.verdict === "right") return copy.verdictRight;
  if (mark.chained) return copy.verdictChained;
  return mark.verdict === "missing" ? copy.verdictMissing : copy.verdictWrong;
}

function effectLabel(mark: StudentMark): string {
  const effect = markEffect(mark);
  return effect === "progress" ? copy.effectProgress : effect === "none" ? copy.effectNone : copy.effectStuck;
}

type Mode = "menu" | "fix" | "dispute";

export default function MarkActions({ entry, markId, anchor, onClose, onSend }: {
  entry: ReplyMarks;
  markId: number;
  anchor: HTMLElement;
  onClose: () => void;
  onSend?: (text: string) => void;
}) {
  const mark = entry.marks.find(m => m.id === markId)!;
  const resolution = entry.resolutions[markId];
  const [mode, setMode] = useState<Mode>("menu");
  const [value, setValue] = useState("");
  const [pos, setPos] = useState({ left: 8, top: 8 });
  const boxRef = useRef<HTMLDivElement>(null);
  const red = mark.tone === "zhu";
  const open = !resolution || resolution === "stands";

  useLayoutEffect(() => {
    const place = () => {
      const r = anchor.getBoundingClientRect();
      const width = boxRef.current?.offsetWidth ?? 300;
      const height = boxRef.current?.offsetHeight ?? 160;
      const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
      const below = r.bottom + 8;
      setPos({ left, top: below + height > window.innerHeight - 8 && r.top - height - 8 > 8 ? r.top - height - 8 : below });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => { window.removeEventListener("resize", place); window.removeEventListener("scroll", place, true); };
  }, [anchor, mode]);

  useEffect(() => {
    const first = boxRef.current?.querySelector<HTMLElement>("input, textarea, button");
    first?.focus();
  }, [mode]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") close(); };
    const onDown = (event: MouseEvent) => { if (!boxRef.current?.contains(event.target as Node) && !anchor.contains(event.target as Node)) close(); };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    return () => { document.removeEventListener("keydown", onKey); document.removeEventListener("mousedown", onDown); };
  });
  const close = () => { onClose(); anchor.focus?.(); };
  const send = (text: string) => { onSend?.(text); close(); };

  const tag = resolution === "fixed" ? copy.fixed : resolution === "retracted" ? copy.retracted : `${mark.main ? `${copy.main} · ` : ""}${verdictLabel(mark)}`;
  const tone = resolution === "fixed" ? "is-pen" : resolution === "retracted" ? "is-muted" : red ? "is-zhu" : "is-pen";

  return createPortal(
    <div ref={boxRef} className="msc-mark-actions" role="dialog" aria-label={copy.dialogLabel(markId)} style={{ left: pos.left, top: pos.top }}>
      <p className={`msc-mark-actions-tag ${tone}`}>{tag}</p>
      <p className="msc-mark-actions-quote">{copy.quoted(mark.quote)}</p>
      {resolution === "fixed" && entry.fixes[markId] && <p className="msc-mark-actions-note">{copy.fixedNote(entry.fixes[markId])}</p>}
      {resolution !== "retracted" && <p className="msc-mark-actions-effect">{effectLabel(mark)}</p>}
      {mode === "menu" && (
        <div className="msc-mark-actions-row">
          {onSend && red && open && <button type="button" className="msc-btn msc-btn-primary msc-btn-sm" onClick={() => { setValue(mark.kind === "caret" ? `${mark.quote}${mark.insert ?? ""}` : mark.quote); setMode("fix"); }}>{copy.fix}</button>}
          {(onSend || sideQuestionAvailable()) && <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" onClick={() => {
            const question = copy.whyQuestion(markId, mark.quote);
            if (requestSideQuestion(question)) close(); else if (onSend) send(question);
          }}>{copy.why}</button>}
          {onSend && open && <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" onClick={() => { setValue(""); setMode("dispute"); }}>{copy.dispute}</button>}
          <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" onClick={close}>{copy.dismiss}</button>
        </div>
      )}
      {mode !== "menu" && (
        <form className="msc-mark-actions-form" onSubmit={event => {
          event.preventDefault();
          if (mode === "fix") { if (value.trim()) send(learnerActionText("fix", markId, value)); }
          else send(learnerActionText("dispute", markId, value.trim() || copy.disputeDefault));
        }}>
          <label>
            <span>{mode === "fix" ? copy.fixLabel : copy.disputeLabel}</span>
            {mode === "fix"
              ? <input value={value} maxLength={200} onChange={event => setValue(event.target.value)} />
              : <textarea value={value} maxLength={300} rows={2} onChange={event => setValue(event.target.value)} />}
          </label>
          <div className="msc-mark-actions-row">
            <button type="submit" className="msc-btn msc-btn-primary msc-btn-sm" disabled={mode === "fix" && !value.trim()}>{copy.send}</button>
            <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" onClick={() => setMode("menu")}>{copy.cancel}</button>
          </div>
        </form>
      )}
    </div>,
    document.body,
  );
}
