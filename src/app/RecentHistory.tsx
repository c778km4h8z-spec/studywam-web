import { useEffect, useMemo, useRef, useState } from "react";
import HandIcon from "../ui/HandIcon.tsx";
import { recentHistory, historyTypeForSession, fallbackHistoryTitle, canOpenHistorySession, type HistorySession } from "../history.ts";
import { historyCopy } from "../copy/history.ts";
import { shellCopy as copy } from "../copy/shell.ts";

const ICON = { solve: "pencil", explain: "check", chat: "chat" } as const;
export default function RecentHistory<T extends HistorySession>({ sessions, currentId, onOpen, onOpenAll, variant = "sidebar" }: {
  sessions: readonly T[]; currentId?: string; onOpen: (session: T) => void;
  onOpenAll: () => void; variant?: "sidebar" | "drawer";
}) {
  const items = useMemo(() => recentHistory(sessions, 10), [sessions]);
  const ref = useRef<HTMLElement>(null);
  const [overflow, setOverflow] = useState(false);
  useEffect(() => {
    const element=ref.current;if(!element)return;
    const update=()=>setOverflow(element.scrollHeight>element.clientHeight+1);
    update();const observer=typeof ResizeObserver!=="undefined"?new ResizeObserver(update):null;
    observer?.observe(element);window.addEventListener("resize",update);
    return()=>{observer?.disconnect();window.removeEventListener("resize",update);};
  }, [items]);
  if (!items.length) return null;
  return <section ref={ref} className={`msc-recent is-${variant}`} data-overflow={overflow || undefined} aria-label={copy.recent}>
    <p className="msc-recent-title paper-meta">{copy.recent}</p>
    <ul className="msc-recent-list">{items.map((session, index) => {
      const canOpen = canOpenHistorySession(session);
      return <li key={String(session.id || index)}>
      <button type="button" data-pressable="shell" className={`msc-recent-item${session.id === currentId ? " is-current" : ""}`} aria-current={session.id === currentId ? "page" : undefined}
        disabled={!canOpen} title={canOpen ? undefined : historyCopy.summaryOnly} onClick={() => onOpen(session)}>
        <HandIcon name={session.notebookId ? "books" : ICON[historyTypeForSession(session)]} className="msc-recent-icon"/>
        <span>{session.title || fallbackHistoryTitle(session.problem)}</span>
      </button>
    </li>;
    })}</ul>
    {variant === "sidebar" && <button type="button" className="msc-recent-all" onClick={onOpenAll}>{copy.allHistory}</button>}
  </section>;
}
