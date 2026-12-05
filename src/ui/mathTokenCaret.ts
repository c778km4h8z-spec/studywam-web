const MATH_TOKEN = "[data-wam-math-source]";

/** The formula the caret is touching (just before or just after it), if any. Formulas are not editable inline, so the
 * caret sits beside them. */
export function mathTokenAtCaret(editor: HTMLElement | null): Element | null {
  const selection = typeof window !== "undefined" ? window.getSelection() : null;
  if (!editor || !selection || !selection.rangeCount || !selection.isCollapsed) return null;
  const node = selection.anchorNode, offset = selection.anchorOffset;
  if (!node || !editor.contains(node)) return null;
  // nodeType checks, not instanceof: the editor may live in another realm (tests, iframes).
  const isToken = (candidate: Node | null | undefined): candidate is Element =>
    candidate?.nodeType === 1 && (candidate as Element).matches(MATH_TOKEN);
  const inside = (node.nodeType === 1 ? node as Element : node.parentElement)?.closest(MATH_TOKEN);
  if (inside && editor.contains(inside)) return inside;
  if (node.nodeType === 3) {
    const length = node.textContent?.length || 0;
    if (offset === 0 && isToken(node.previousSibling)) return node.previousSibling;
    if (offset >= length && isToken(node.nextSibling)) return node.nextSibling;
    return null;
  }
  const before = node.childNodes[offset - 1], after = node.childNodes[offset];
  return isToken(before) ? before : isToken(after) ? after : null;
}
