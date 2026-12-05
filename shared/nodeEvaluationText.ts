const NAME = "node-evaluation";

type NodeTag = { kind: "open" | "close"; length: number; complete: boolean; strict: boolean };
type NodeBlock = { json: string; strict: boolean };

/** Only the reserved name is recognized. In particular, mathematical `<`,
 * unrelated tags, and names such as node-evaluation-example stay intact. */
function nodeTag(text: string, final: boolean): NodeTag | "pending" | null {
  const match = /^<\s*(\/\s*)?node-evaluation/i.exec(text);
  if (!match) {
    const partial = /^<\s*(\/\s*)?([a-z-]*)$/i.exec(text);
    if (!partial || !NAME.startsWith(partial[2].toLowerCase())) return null;
    if (!final) return "pending";
    // A bare `<` or `< n` is ambiguous ordinary text. Only a distinctive
    // truncated reserved name is hidden when a stream stops.
    if (partial[2].length < "node-".length) return null;
    return { kind: partial[1] ? "close" : "open", length: text.length, complete: false, strict: false };
  }
  const kind = match[1] ? "close" : "open";
  const rest = text.slice(match[0].length);
  if (rest && !/^[\s"'/>\{]/u.test(rest)) return null;
  const ending = /^[\s"'/]*>/u.exec(rest);
  if (ending) {
    const length = match[0].length + ending[0].length;
    const exact = kind === "open" ? `<${NAME}>` : `</${NAME}>`;
    return { kind, length, complete: true, strict: text.slice(0, length).toLowerCase() === exact };
  }
  if (/^[\s"'/]*$/u.test(rest) && !final) return "pending";
  // Missing `>` is still an internal block, including an immediately
  // following JSON object. It can never become a valid evaluation.
  const suffix = /^[\s"'/]*/u.exec(rest)![0];
  return { kind, length: match[0].length + suffix.length, complete: false, strict: false };
}

function nodeTextFilter(collect?: (block: NodeBlock) => void) {
  let pending = "";
  let depth = 0;
  let block: NodeBlock | null = null;
  let quoted = false;
  let escaped = false;
  const body = (text: string) => {
    if (block && collect) block.json += text;
    for (const character of text) {
      if (escaped) { escaped = false; continue; }
      if (quoted && character === "\\") { escaped = true; continue; }
      if (character === '"') quoted = !quoted;
    }
  };
  const consume = (final: boolean) => {
    let output = "";
    while (pending) {
      const start = pending.indexOf("<");
      if (start !== 0) {
        const length = start < 0 ? pending.length : start;
        const text = pending.slice(0, length);
        if (depth) body(text); else output += text;
        pending = pending.slice(length);
        continue;
      }
      // A delimiter inside a JSON string is data, not the end of the block.
      // Keep hiding an unterminated string rather than exposing its tail.
      const tag = depth && quoted ? null : nodeTag(pending, final);
      if (tag === "pending") break;
      if (!tag) {
        if (depth) body("<"); else output += "<";
        pending = pending.slice(1);
        continue;
      }
      const rawTag = pending.slice(0, tag.length);
      pending = pending.slice(tag.length);
      if (tag.kind === "open") {
        if (!depth) { block = { json: "", strict: tag.strict }; quoted = false; escaped = false; }
        else { body(rawTag); if (block) block.strict = false; }
        depth++;
      } else if (depth) {
        // A truncated close must not release subsequent internal text.
        if (!tag.complete) { body(rawTag); if (block) block.strict = false; continue; }
        depth--;
        if (depth) body(rawTag);
        else if (block) {
          block.strict &&= tag.strict;
          collect?.(block);
          block = null;
        }
      } else collect?.({ json: "", strict: false });
    }
    if (final && block) { block.strict = false; collect?.(block); block = null; depth = 0; }
    return output;
  };
  return {
    push(text: string) { pending += text; return consume(false); },
    finish() { return consume(true); },
  };
}

/** Assistant-only projection. The caller must keep student messages unchanged.
 * Provider raw text remains available for strict final metadata validation. */
export function createNodeEvaluationText() { return nodeTextFilter(); }

export function stripNodeEvaluationText(text: string, streaming = false): string {
  const filter = createNodeEvaluationText();
  return filter.push(text) + (streaming ? "" : filter.finish());
}

type TextBlock = Record<string, unknown> & { type: "text"; text: string };
function isTextBlock(value: unknown): value is TextBlock {
  if (!value || typeof value !== "object") return false;
  const block = value as Record<string, unknown>;
  return block.type === "text" && typeof block.text === "string";
}

/** Assistant API content may contain several text blocks around images. The
 * hidden-block state follows the text across those boundaries; other blocks
 * and uncontaminated content keep their original references. */
export function stripNodeEvaluationContent(content: unknown): unknown {
  if (typeof content === "string") return stripNodeEvaluationText(content);
  if (!Array.isArray(content)) return content;
  const text = content.filter(isTextBlock).map(block => block.text).join("");
  if (stripNodeEvaluationText(text) === text) return content;
  const filter = createNodeEvaluationText();
  let lastTextIndex = -1;
  const cleaned = content.map((block, index) => {
    if (!isTextBlock(block)) return block;
    lastTextIndex = index;
    const text = filter.push(block.text);
    return text === block.text ? block : { ...block, text };
  });
  const tail = filter.finish();
  if (lastTextIndex >= 0 && tail) cleaned[lastTextIndex] = { ...cleaned[lastTextIndex], text: cleaned[lastTextIndex].text + tail };
  return cleaned;
}

/** Hiding malformed metadata does not authorize it as node evidence. Reject
 * duplicates, nested blocks, incomplete delimiters, and tolerant spellings. */
export function readNodeEvaluationText(text: string): { text: string; json?: string } {
  const blocks: NodeBlock[] = [];
  const filter = nodeTextFilter(block => blocks.push(block));
  const visible = filter.push(text) + filter.finish();
  const json = blocks.length === 1 && blocks[0].strict ? blocks[0].json : undefined;
  return { text: visible, ...(json !== undefined ? { json } : {}) };
}
