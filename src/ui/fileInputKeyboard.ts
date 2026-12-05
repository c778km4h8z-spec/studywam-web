import type { KeyboardEvent as ReactKeyboardEvent } from "react";

/** Activate a hidden file input when its keyboard-accessible label is focused. */
export function activateHiddenFileInput(event: ReactKeyboardEvent<HTMLElement>) {
  if (event.key !== "Enter" && event.key !== " ") return;
  const input = event.currentTarget.querySelector<HTMLInputElement>("input[type='file']");
  if (!input || input.disabled) return;
  const scrollX = typeof window !== "undefined" ? window.scrollX : 0;
  const scrollY = typeof window !== "undefined" ? window.scrollY : 0;
  event.preventDefault();
  input.click();
  if (typeof window !== "undefined") {
    requestAnimationFrame(() => {
      window.scrollTo(scrollX, scrollY);
    });
  }
}
