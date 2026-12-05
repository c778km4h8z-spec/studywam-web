import { forwardRef, useContext, useEffect, useRef, type ButtonHTMLAttributes, type HTMLAttributes, type ReactNode } from 'react';
import usePresence from './usePresence.ts';
import { PresenceContext } from './presenceContext.ts';

type PresenceValue = { open: boolean; phase: 'enter' | 'exit' | 'static'; present?: boolean };

let scrollLockDepth = 0;
let scrollLockSnapshot: string | null = null;

function shouldLockOverlayScroll(className?: string) {
  if (!className) return false;
  return /(?:^|\s)[\w-]*(?:layer|overlay)(?:\s|$)/.test(className);
}

function lockPageScroll() {
  scrollLockDepth += 1;
  if (scrollLockDepth !== 1 || typeof document === 'undefined') return;
  scrollLockSnapshot = document.body.style.overflow;
  document.body.style.overflow = 'hidden';
}

function unlockPageScroll() {
  if (scrollLockDepth === 0) return;
  scrollLockDepth -= 1;
  if (scrollLockDepth !== 0 || typeof document === 'undefined') return;
  document.body.style.overflow = scrollLockSnapshot ?? '';
  scrollLockSnapshot = null;
}

function useOverlayScrollLock(active: boolean) {
  useEffect(() => {
    if (!active) return undefined;
    lockPageScroll();
    return () => unlockPageScroll();
  }, [active]);
}

/** Keep the last children only for exit paint. Context also releases nested modal focus. */
export default function Presence({children,durationToken="--dur"}:{children:ReactNode;durationToken?:"--dur"|"--dur-fast"|"--dur-slow"}) {
  const parent=useContext(PresenceContext);
  const presence=usePresence(Boolean(children) && parent.open,durationToken);
  const last=useRef<ReactNode>(null);
  if(children)last.current=children;
  if(!presence.present) {last.current=null;return null;}
  return <PresenceContext.Provider value={presence}>{children || last.current}</PresenceContext.Provider>;
}
/** Context survives portals; no layout wrapper is introduced around the surface. */
export const MotionLayer=forwardRef<HTMLDivElement,HTMLAttributes<HTMLDivElement>>(function MotionLayer(props,ref){
  const { open, phase, present } = useContext(PresenceContext) as PresenceValue;
  const lockScroll = shouldLockOverlayScroll(props.className) && (present ?? open);
  useOverlayScrollLock(lockScroll);
  return <div {...props} ref={ref} data-presence={phase} aria-hidden={!open || undefined} {...(!open?{inert:''}:{})} />;
});

export const MotionListItem=forwardRef<HTMLLIElement,HTMLAttributes<HTMLLIElement>>(function MotionListItem(props,ref){
  const {open,phase}=useContext(PresenceContext);
  return <li {...props} ref={ref} data-presence={phase} aria-hidden={!open || undefined} {...(!open?{inert:''}:{})} />;
});
export const MotionButton=forwardRef<HTMLButtonElement,ButtonHTMLAttributes<HTMLButtonElement>>(function MotionButton(props,ref){
  const {open,phase}=useContext(PresenceContext);
  return <button {...props} ref={ref} data-presence={phase} aria-hidden={!open || undefined} {...(!open?{inert:''}:{})} />;
});
