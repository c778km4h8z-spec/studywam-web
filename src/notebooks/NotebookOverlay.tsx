import type { ReactNode } from "react";
import { createPortal } from "react-dom";

/** Escape the scrolling page's stacking context while inheriting the app theme. */
export default function NotebookOverlay({ children }: { children: ReactNode }) {
  const target = typeof document === "undefined" ? null : document.querySelector(".msc-app") || document.body;
  return target ? createPortal(children, target) : children;
}
