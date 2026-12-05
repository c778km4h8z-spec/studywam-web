import { createContext, useContext, useState, type ReactNode } from "react";

/**
 * An empty slot in the app's top bar (`.msc-title-row`) that a page rendered inside `main` can fill through a portal.
 * Today only the home teacher pane uses it: on a phone the teacher's name and the "…" menu live in the top bar instead of a row of their own.
 * Whether the slot is visible is decided by CSS (phoneSlim.css 6.); with no page filling it, the slot is an empty, hidden element.
 */
const HeaderSlotContext = createContext<HTMLElement | null>(null);

/** Holds the slot element for the shell: `setSlot` is the ref of `<HeaderSlotTarget />`; the page reads the element with `useHeaderSlot()`. */
export function useHeaderSlotState() {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  return { slot, setSlot };
}

export function HeaderSlotProvider({ slot, children }: { slot: HTMLElement | null; children: ReactNode }) {
  return <HeaderSlotContext.Provider value={slot}>{children}</HeaderSlotContext.Provider>;
}

export function HeaderSlotTarget({ setSlot }: { setSlot: (element: HTMLElement | null) => void }) {
  return <div className="msc-header-pane-slot" ref={setSlot} />;
}

export const useHeaderSlot = (): HTMLElement | null => useContext(HeaderSlotContext);
