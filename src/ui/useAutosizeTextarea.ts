import { useEffect, useLayoutEffect, useRef } from "react";

const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/**
 * Return a textarea ref that grows with its content and re-measures when the
 * viewport width changes. CSS owns the maximum height and inner overflow;
 * this hook only measures the content height.
 */
export function useAutosizeTextarea(value: string) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useIsomorphicLayoutEffect(() => {
    const measure = () => {
      const textarea = textareaRef.current;
      if (!textarea) return;
      textarea.style.height = "auto";
      const styles = textarea.ownerDocument.defaultView?.getComputedStyle(textarea);
      const cap = styles ? Number.parseFloat(styles.maxHeight) : Number.NaN;
      const next = textarea.scrollHeight;
      const height = Number.isFinite(cap) && cap > 0 ? Math.min(next, cap) : next;
      textarea.style.height = `${height}px`;
    };

    measure();
    if (typeof window === "undefined") return undefined;
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [value]);

  return textareaRef;
}
