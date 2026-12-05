import { MAX_QUOTED_REPLY_LENGTH } from "../../shared/quotedReply.ts";

export const MAX_REPLY_QUOTE_LENGTH = MAX_QUOTED_REPLY_LENGTH;

export type ReplyQuoteDomResult =
  | { kind: "valid"; text: string; body: HTMLElement }
  | { kind: "none" }
  | { kind: "invalid"; reason: "unsupported" | "cross-body" | "too-long" };

const UNSUPPORTED = ".katex,.msc-diagram,.msc-diagram-card,.msc-visually-hidden,math,svg,img,button,input,textarea,select,script,style,[aria-hidden='true'],[hidden],[data-reply-quote-ui],[contenteditable='true']";
const BLOCKS = new Set(["P", "DIV", "LI", "PRE", "BLOCKQUOTE", "H1", "H2", "H3", "H4", "H5", "H6"]);
const UNSUPPORTED_ATOM = "\uFFFC";

function elementOf(node: Node): Element | null {
  return node.nodeType === 1 ? node as Element : node.parentElement;
}

/** Closed disclosure content is hidden by the browser, even when computed display is block. */
function hiddenByClosedDetails(node: Node): boolean {
  let ancestor = node.parentElement;
  while (ancestor) {
    if (ancestor.tagName === "DETAILS" && !ancestor.hasAttribute("open")) {
      const summary = Array.from(ancestor.children).find(child => child.tagName === "SUMMARY");
      if (!summary?.contains(node)) return true;
    }
    ancestor = ancestor.parentElement;
  }
  return false;
}

function hidden(element: Element): boolean {
  if (hiddenByClosedDetails(element)) return true;
  try {
    const style = element.ownerDocument.defaultView?.getComputedStyle(element);
    return style?.display === "none" || style?.visibility === "hidden" || style?.visibility === "collapse";
  } catch {
    // Some non-browser DOMs can't compute MathML styles; the atom selector still rejects it.
    return false;
  }
}

function unsupported(element: Element): boolean {
  return element.matches(UNSUPPORTED) || hidden(element);
}

function unsupportedAncestor(node: Node, body: HTMLElement): boolean {
  if (hiddenByClosedDetails(node)) return true;
  let element = elementOf(node);
  const atom = element?.closest(UNSUPPORTED);
  if (atom && (body.contains(atom) || atom.contains(body))) return true;
  while (element) {
    if (unsupported(element)) return true;
    element = element.parentElement;
  }
  return false;
}

/** Strict overlap: touching the edge of a formula isn't selecting that formula. */
function overlaps(range: Range, node: Node): boolean {
  const span = node.ownerDocument!.createRange();
  span.selectNode(node);
  const start = range.cloneRange();
  const end = range.cloneRange();
  const nodeStart = span.cloneRange();
  start.collapse(true); end.collapse(false); nodeStart.collapse(true); span.collapse(false);
  return end.compareBoundaryPoints(0, nodeStart) > 0 && start.compareBoundaryPoints(0, span) < 0;
}

function serialized(node: Node, markUnsupported: boolean): string {
  if (markUnsupported && hiddenByClosedDetails(node)) return UNSUPPORTED_ATOM;
  if (node.nodeType === 3) return node.nodeValue || "";
  if (node.nodeType !== 1 && node.nodeType !== 11) return "";
  const element = node.nodeType === 1 ? node as Element : null;
  if (element && markUnsupported && unsupported(element)) return UNSUPPORTED_ATOM;
  if (element?.tagName === "BR") return "\n";
  let text = "";
  for (const child of Array.from(node.childNodes)) {
    const isBlock = child.nodeType === 1 && BLOCKS.has((child as Element).tagName);
    if (isBlock && text && !text.endsWith("\n")) text += "\n";
    text += markUnsupported && child.nodeType === 1 && (child as Element).hasAttribute("data-reply-quote-body")
      ? UNSUPPORTED_ATOM : serialized(child, markUnsupported);
    if (isBlock && text && !text.endsWith("\n")) text += "\n";
  }
  return text;
}

function cleanBoundaries(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(/\u00a0/g, " ").replace(/^\n+|\n+$/g, "");
}

/** Read only the selected, rendered body; never fall back to hidden/source text. */
export function readReplyQuoteSelection(selection: Selection | null, body: HTMLElement): ReplyQuoteDomResult {
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return { kind: "none" };
  const range = selection.getRangeAt(0);
  if (!body.contains(range.startContainer) || !body.contains(range.endContainer)) {
    return { kind: "invalid", reason: "cross-body" };
  }
  if (unsupportedAncestor(range.startContainer, body) || unsupportedAncestor(range.endContainer, body)) {
    return { kind: "invalid", reason: "unsupported" };
  }
  for (const element of Array.from(body.querySelectorAll("*"))) {
    if (!overlaps(range, element)) continue;
    if (unsupported(element) || element.hasAttribute("data-reply-quote-body")) {
      return { kind: "invalid", reason: element.hasAttribute("data-reply-quote-body") ? "cross-body" : "unsupported" };
    }
  }
  const textNodes = body.ownerDocument.createTreeWalker(body, 4);
  let textNode = textNodes.nextNode();
  while (textNode) {
    if (hiddenByClosedDetails(textNode) && overlaps(range, textNode)) return { kind: "invalid", reason: "unsupported" };
    textNode = textNodes.nextNode();
  }
  const text = cleanBoundaries(serialized(range.cloneContents(), false));
  if (!text.trim()) return { kind: "none" };
  if (text.length > MAX_REPLY_QUOTE_LENGTH) return { kind: "invalid", reason: "too-long" };
  return { kind: "valid", text, body };
}

/** Unsupported atoms stay in the sentence until filtering, so no fake prose is joined. */
export function sentenceChoices(body: HTMLElement): string[] {
  if (unsupportedAncestor(body, body)) return [];
  const text = cleanBoundaries(serialized(body, true));
  const choices: string[] = [];
  const segmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "sentence" }) : null;
  for (const paragraph of text.split(/\n+/)) {
    const segments = segmenter
      ? Array.from(segmenter.segment(paragraph), item => item.segment)
      : paragraph.match(/.+?(?:[。！？!?]+|\.(?!\d)(?=\s|$)|$)/g) || [];
    for (const segment of segments) {
      const sentence = segment.trim();
      if (sentence && !sentence.includes(UNSUPPORTED_ATOM) && sentence.length <= MAX_REPLY_QUOTE_LENGTH) choices.push(sentence);
    }
  }
  return choices;
}
