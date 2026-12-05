import { useContext, useEffect, useRef, type PointerEvent, type ReactNode, type RefObject } from "react";
import { MotionLayer } from "../ui/Presence.tsx";
import useModalFocus from "../ui/useModalFocus.ts";
import { PresenceContext } from "../ui/presenceContext.ts";
import HandIcon from "../ui/HandIcon.tsx";
import WordmarkLogo from "../ui/WordmarkLogo.tsx";
import { shellCopy as copy } from "../copy/shell.ts";
import { historyCopy } from "../copy/history.ts";
import RecentHistory from "./RecentHistory.tsx";
import type { StoredHistorySession } from "../history/runtimeTypes.ts";

/** 向左滑超过这个距离（且横向位移大于纵向）就关闭抽屉（R1-02 §4）。 */
const SWIPE_CLOSE_PX = 60;

export default function MobileDrawer({ triggerRef, onClose, sessions, currentId, onOpen, onSearch, onNewProblem, children }: {
  triggerRef: RefObject<HTMLButtonElement>;
  onClose: () => void;
  sessions: StoredHistorySession[];
  currentId?: string;
  onOpen: (session: StoredHistorySession) => void;
  onSearch: () => void;
  onNewProblem: () => void;
  children: ReactNode;
}) {
  const ref = useModalFocus<HTMLElement>(true, onClose, { returnFocus: triggerRef, preventScroll: true });
  const swipe = useRef<{ id: number; x: number; y: number } | null>(null);
  // 左滑结束时浏览器还会补发一次 click，滑动关闭后要吞掉它，免得误点到抽屉里的某一项。
  const swiped = useRef(false);
  const { open } = useContext(PresenceContext);

  useEffect(() => {
    if (!open) return;
    swipe.current = null;
    swiped.current = false;
    ref.current?.querySelector<HTMLButtonElement>(".msc-sidebar-item:not([disabled])")?.focus({ preventScroll: true });
  }, [ref, open]);

  const startSwipe = (event: PointerEvent) => {
    if (!event.isPrimary) return;
    swiped.current = false;
    swipe.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
  };
  const endSwipe = (event: PointerEvent) => {
    const start = swipe.current;
    swipe.current = null;
    if (!start || start.id !== event.pointerId) return;
    const dx = start.x - event.clientX;
    if (dx > SWIPE_CLOSE_PX && dx > Math.abs(start.y - event.clientY)) {
      swiped.current = true;
      onClose();
    }
  };

  return (
    <MotionLayer className="msc-nav-layer">
      <button type="button" tabIndex={-1} className="msc-nav-backdrop" aria-label={copy.close} onClick={onClose} />
      <section
        ref={ref}
        id="studywam-navigation"
        className="msc-nav-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={copy.navDialog}
        tabIndex={-1}
        onPointerDown={startSwipe}
        onPointerCancel={() => { swipe.current = null; }}
        onPointerUp={endSwipe}
        onClickCapture={(event) => {
          if (!swiped.current) return;
          swiped.current = false;
          event.preventDefault();
          event.stopPropagation();
        }}
      >
        <header className="msc-nav-drawer-head">
          <WordmarkLogo />
          <button type="button" className="msc-nav-search" aria-label={historyCopy.searchLabel} onClick={onSearch}>
            <HandIcon name="search" className="paper-pencil-wave" />
          </button>
        </header>
        {children}
        <RecentHistory sessions={sessions} currentId={currentId} onOpen={onOpen} onOpenAll={onSearch} variant="drawer" />
        <footer className="msc-nav-drawer-foot">
          <button type="button" className="msc-btn msc-btn-primary" onClick={onNewProblem}>
            <HandIcon name="plus" />{copy.newProblem}
          </button>
        </footer>
      </section>
    </MotionLayer>
  );
}
