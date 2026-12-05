import { useContext, useEffect, useRef } from "react";
import { PresenceContext } from "./presenceContext.ts";
import type { RefObject } from "react";

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "area[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type=hidden])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "iframe",
  "object",
  "embed",
  "[contenteditable=true]",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

function focusableElements(container: HTMLElement | null) {
  if (!container) return [];
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((element) => {
    if (element.hidden) return false;
    const style = window.getComputedStyle(element);
    return style.display !== "none" && style.visibility !== "hidden";
  });
}

/**
 * Keeps keyboard focus inside an open modal and returns focus to its trigger
 * after the modal closes. Escape is supported when an onClose callback exists.
 */
export default function useModalFocus<T extends HTMLElement = HTMLElement>(
  open: boolean,
  onClose?: () => void,
  options?: {
    initialFocus?: "container";
    returnFocus?: RefObject<HTMLElement>;
    preventScroll?: boolean;
  },
) {
  const presence = useContext(PresenceContext);
  const active = open && presence.open;
  // 容器元素类型由调用方按挂载的标签决定；焦点逻辑只依赖 HTMLElement。
  const containerRef = useRef<T | null>(null);
  const onCloseRef = useRef(onClose);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  onCloseRef.current = onClose;
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const focus = (element: HTMLElement) => optionsRef.current?.preventScroll
    ? element.focus({ preventScroll: true }) : element.focus();

  useEffect(() => {
    if (!active) return undefined;

    if (!restoreFocusRef.current) {
      restoreFocusRef.current = optionsRef.current?.returnFocus?.current || (document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null);
    }

    const container = containerRef.current;
    if (!container) return undefined;

    const focusables = focusableElements(container);
    focus(optionsRef.current?.initialFocus === "container" ? container : focusables[0] || container);

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && onCloseRef.current) {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab") return;

      const currentFocusables = focusableElements(container);
      if (currentFocusables.length === 0) {
        event.preventDefault();
        focus(container);
        return;
      }

      const first = currentFocusables[0];
      const last = currentFocusables[currentFocusables.length - 1];
      if (event.shiftKey && (document.activeElement === first || document.activeElement === container)) {
        event.preventDefault();
        focus(last);
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        focus(first);
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      const previous = restoreFocusRef.current;
      restoreFocusRef.current = null;
      if (previous && document.contains(previous)) focus(previous);
    };
  }, [active]);

  return containerRef;
}
