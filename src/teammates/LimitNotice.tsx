import { createPortal } from "react-dom";
import { useRef } from "react";
import Presence, { MotionLayer } from "../ui/Presence.tsx";
import useModalFocus from "../ui/useModalFocus.ts";
import { teammatesPageCopy as copy } from "../copy/teammatesPage.ts";

/**
 * Why "add a teammate" / "new group" did nothing: shown only when the learner asks for it (Free is at its teammate limit, group chats need
 * Pro, a list is full), not as standing text in the conversation list. `onPlans` is given when upgrading would help.
 */
export default function LimitNotice({ message, onPlans, onClose }: { message: string | null; onPlans?: () => void; onClose: () => void }) {
  const last = useRef(message);
  if (message) last.current = message;
  const ref = useModalFocus<HTMLDivElement>(Boolean(message), onClose, { preventScroll: true });
  const target = typeof document === "undefined" ? null : document.body;
  return <Presence>{message && target ? createPortal(
    <MotionLayer className="msc-action-menu-layer msc-mates-limit-layer">
      <button type="button" className="msc-action-menu-backdrop" aria-label={copy.limitClose} onClick={onClose} />
      <div ref={ref} className="msc-mates-limit" role="dialog" aria-modal="true" aria-label={copy.limitDialog} tabIndex={-1}>
        <p>{last.current}</p>
        <div className="msc-mates-limit-actions">
          {onPlans && <button type="button" className="msc-btn msc-btn-primary" onClick={() => { onClose(); onPlans(); }}>{copy.limitSeePlans}</button>}
          <button type="button" className="msc-btn msc-btn-text" onClick={onClose}>{copy.limitClose}</button>
        </div>
      </div>
    </MotionLayer>, target) : null}</Presence>;
}
