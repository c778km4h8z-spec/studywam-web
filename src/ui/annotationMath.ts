type Part = { end: number; math: boolean };

// Display-only compatibility for old annotation text. Keep the general renderer,
// stored evidence and mathematical signs unchanged. Delimited math, code, HTML
// source and unfinished delimiters are opaque to this adapter.
const protectedSource = /(`+)[\s\S]*?\1|`[\s\S]*$|<(?:code|pre)\b[^>]*>[\s\S]*?<\/(?:code|pre)>|<[^>]*>|\\+\[[\s\S]*?\\+\]|\\+\([\s\S]*?\\+\)|\$\$[\s\S]*?\$\$|\$[^$\n]+\$|(?:\$|\\+[([])[\s\S]*$/g;
const identifierEdge = /[A-Za-z0-9_./\\^{}[\]]/;

function wrapBareMath(text: string): string {
  const space = (at: number) => { while (/[ \t]/.test(text[at] ?? "\n")) at++; return at; };
  const group = (at: number, depth: number): Part | null => {
    const closing = ({ "(": ")", "[": "]", "{": "}" } as Record<string, string>)[text[at]];
    if (!closing || depth > 8) return null;
    const inner = expression(space(at + 1), depth + 1);
    if (!inner || text[space(inner.end)] !== closing) return null;
    return { end: space(inner.end) + 1, math: inner.math };
  };
  const atom = (at: number, depth: number): Part | null => {
    if (depth > 8) return null;
    let part: Part | null = null;
    if (/[([{]/.test(text[at] ?? "")) part = group(at, depth);
    else if (text[at] === "\\") {
      const command = /^\\(frac|sqrt)\b/.exec(text.slice(at));
      if (!command) return null;
      let next = space(at + command[0].length);
      if (command[1] === "sqrt" && text[next] === "[") {
        const index = group(next, depth + 1);
        if (!index) return null;
        next = space(index.end);
      }
      if (text[next] !== "{") return null;
      const first = group(next, depth + 1);
      if (!first) return null;
      part = first;
      if (command[1] === "frac") {
        next = space(first.end);
        if (text[next] !== "{") return null;
        part = group(next, depth + 1);
        if (!part) return null;
      }
      part = { end: part.end, math: true };
    } else {
      const token = /^(?:[A-Za-z]+|\d+(?:\.\d+)?)/.exec(text.slice(at))?.[0];
      // Multi-letter prose/identifiers are ambiguous. Accept an uppercase
      // coefficient joined to one lowercase variable, such as At in old notes.
      if (!token || (/^[A-Za-z]/.test(token) && token.length !== 1 && !/^[A-Z][a-z]$/.test(token))) return null;
      part = { end: at + token.length, math: false };
    }
    if (!part) return null;
    while (text[part.end] === "^" || text[part.end] === "_") {
      const atScript: number = part.end + 1;
      const braced: Part | null = text[atScript] === "{" ? group(atScript, depth + 1) : null;
      const simple = /^[+-]?\d+|^[A-Za-z](?![A-Za-z])/.exec(text.slice(atScript));
      if (!braced && !simple) return null;
      part = { end: braced?.end ?? atScript + simple![0].length, math: true };
    }
    return part;
  };
  const term = (at: number, depth: number): Part | null => {
    let result = atom(at, depth);
    if (!result) return null;
    while (true) {
      const next = space(result.end);
      const factor = atom(next, depth);
      if (!factor) break;
      result = { end: factor.end, math: result.math || factor.math };
    }
    return result;
  };
  const expression = (at: number, depth: number): Part | null => {
    const start = /[+-]/.test(text[at] ?? "") ? space(at + 1) : at;
    let result = term(start, depth);
    if (!result) return null;
    while (/[+*/=\-]/.test(text[space(result.end)] ?? "")) {
      const right = term(space(space(result.end) + 1), depth);
      if (!right) return null;
      result = { end: right.end, math: result.math || right.math };
    }
    return result;
  };

  let output = "", cursor = 0;
  while (cursor < text.length) {
    if (identifierEdge.test(text[cursor - 1] ?? "") || !/[A-Za-z0-9\\([+\-]/.test(text[cursor])) {
      output += text[cursor++]; continue;
    }
    const part = expression(cursor, 0);
    if (part?.math && !identifierEdge.test(text[part.end] ?? "") && !/[({]/.test(text[part.end] ?? "")) {
      output += `$${text.slice(cursor, part.end)}$`; cursor = part.end; continue;
    }
    // Do not salvage the tail of a word, path or malformed expression as math.
    const unchanged = /^[A-Za-z][A-Za-z0-9_./\\^-]*/.exec(text.slice(cursor))?.[0]
      ?? /^[A-Za-z0-9\\^_{}()[\]+*/=.\- \t]+/.exec(text.slice(cursor))?.[0]
      ?? text[cursor];
    output += unchanged; cursor += unchanged.length;
  }
  return output;
}

export function annotationMathText(value: unknown): string {
  const source = String(value ?? "");
  let output = "", cursor = 0;
  for (const match of source.matchAll(protectedSource)) {
    output += wrapBareMath(source.slice(cursor, match.index)) + match[0];
    cursor = match.index + match[0].length;
  }
  return output + wrapBareMath(source.slice(cursor));
}
