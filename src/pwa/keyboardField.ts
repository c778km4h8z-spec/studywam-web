/**
 * DOM questions the keyboard sync asks about the focused field. Kept apart from
 * `keyboardViewport.ts` so the geometry there stays readable.
 */

const NON_TEXT_INPUT_TYPES = ["button", "checkbox", "color", "file", "hidden", "image", "radio", "range", "reset", "submit"];

/** The focused element when it is one that brings up the software keyboard, else null. */
export function focusedTextField(document: Document): HTMLElement | null {
  const element = document.activeElement as HTMLElement | null;
  if (!element) return null;
  if (element.isContentEditable || element.tagName === "TEXTAREA") return element;
  if (element.tagName !== "INPUT") return null;
  return NON_TEXT_INPUT_TYPES.includes((element as HTMLInputElement).type) ? null : element;
}

/** iPhone and iPad WebKit: Safari tabs, home-screen apps and in-app browsers. iPadOS reports itself as a Mac. */
export function isIosWebKit(target: Window): boolean {
  const navigator = target.navigator as Navigator | undefined;
  if (!navigator) return false;
  return /iPad|iPhone|iPod/i.test(navigator.userAgent ?? "")
    || (navigator.platform === "MacIntel" && (navigator.maxTouchPoints ?? 0) > 1);
}

export type FieldPlacement = {
  /** The app shell lays the field out. False inside a `position: fixed` overlay (dialog, drawer, sheet) or outside `.msc-app`:
   * those span the layout viewport, so only WebKit's own pan can lift them above the keyboard. */
  inShell: boolean;
  /** No ancestor inside the shell has scrollable overflow, so nothing but the page itself can move the field. */
  pinned: boolean;
};

export function fieldPlacement(element: HTMLElement, target: Window): FieldPlacement {
  const shell = element.closest(".msc-app");
  if (!shell) return { inShell: false, pinned: false };
  let pinned = true;
  for (let node: HTMLElement | null = element; node && node !== shell; node = node.parentElement) {
    const style = target.getComputedStyle(node);
    if (style.position === "fixed") return { inShell: false, pinned: false };
    if (node !== element && style.overflowY !== "visible" && node.scrollHeight > node.clientHeight + 1) pinned = false;
  }
  return { inShell: true, pinned };
}

const REVEAL_GAP = 12;

/**
 * Scroll the field into the visible part of each scroll container around it, without touching the page scroll.
 * Stands in for WebKit's reveal, which pans the whole page instead.
 */
export function revealFieldInScrollers(element: HTMLElement, target: Window): void {
  const shell = element.closest(".msc-app");
  for (let node = element.parentElement; node && node !== shell; node = node.parentElement) {
    if (node.scrollHeight <= node.clientHeight + 1) continue;
    if (!/^(auto|scroll)$/.test(target.getComputedStyle(node).overflowY)) continue;
    const box = node.getBoundingClientRect();
    const top = box.top + node.clientTop;
    const bottom = top + node.clientHeight;
    const rect = element.getBoundingClientRect();
    // A field taller than its scroller cannot fit; typing reveals the caret inside it.
    if (rect.height > bottom - top) continue;
    const gap = rect.height + REVEAL_GAP * 2 <= bottom - top ? REVEAL_GAP : 0;
    const delta = rect.bottom > bottom - gap ? rect.bottom - bottom + gap
      : rect.top < top + gap ? rect.top - top - gap : 0;
    if (delta) node.scrollTop += Math.round(delta);
  }
}

/** Whether a touch that starts on `start` has something of its own to scroll (in either axis) before the page. */
export function touchHasScroller(start: EventTarget | null, target: Window): boolean {
  let node = start as HTMLElement | null;
  // Older WebKit targets touches at text nodes.
  if (node && typeof node.closest !== "function") node = node.parentElement;
  if (!node) return false;
  const shell = node.closest(".msc-app");
  for (; node && node !== shell; node = node.parentElement) {
    const tall = node.scrollHeight > node.clientHeight + 1;
    const wide = node.scrollWidth > node.clientWidth + 1;
    if (!tall && !wide) continue;
    const style = target.getComputedStyle(node);
    if (tall && /^(auto|scroll)$/.test(style.overflowY)) return true;
    if (wide && /^(auto|scroll)$/.test(style.overflowX)) return true;
  }
  return false;
}
