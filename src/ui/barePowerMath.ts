import { annotationMathText } from "./annotationMath.ts";

// This is a reading adapter only. The editor and stored source keep the original
// caret notation. Reuse the existing conservative algebra parser, then accept
// only its complete expressions with a numeric power.
const protectedSource = /(`+)(?!`)[\s\S]*?\1(?!`)|`[\s\S]*$|^ {0,3}(~{3,})[^\n]*(?:\n[\s\S]*?(?:^ {0,3}\2~*[ \t]*(?:\n|$)|$)|$)|^(?: {4}|\t).*$|<(?:code|pre)\b(?:"[^"]*"|'[^']*'|[^'"<>])*>[\s\S]*?(?:<\/(?:code|pre)>|$)|<(?:"[^"]*"|'[^']*'|[^'"<>])*>|(?:^|[^a-z0-9+.-])(?:[a-z][a-z0-9+.-]*:\/\/|(?:mailto|tel|data):)[^\s<>"`]+|(?:^|[^A-Za-z0-9.!#$%&'*+\/=?^_`{|}~-])[A-Za-z0-9.!#$%&'*+\/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|\\+\[[\s\S]*?\\+\]|\\+\([\s\S]*?\\+\)|\$\$[\s\S]*?\$\$|\$[^$\n]+\$|(?:\$|\\+[([])[\s\S]*$|^.*(?:\b(?:xor|bitwise)\b|\^=|\u5f02\u6216|\u6309\u4f4d).*$/gim;
const numericPower = /\^(?:[+-]?\d+|\{[+-]?\d+\})/;
const emphasis = /\*\*(?=\S)([\s\S]*?\S)\*\*|\*(?=\S)([^*\n]*?\S)\*/g;
const scriptRuns = /(?:[\^_](?:\{[^{}]*\}|[+-]?\d+|[A-Za-z]))+/g;
const scriptToken = /([\^_])(?:\{[^{}]*\}|[+-]?\d+|[A-Za-z])/g;
// The legacy parser scans expression suffixes. A bounded reading-only pass keeps
// long or malformed streamed lines cheap; explicit LaTeX is never limited here.
export const MAX_BARE_POWER_LINE_LENGTH = 1024;

function hasRepeatedScript(expression: string): boolean {
  if (/[\^_]\{[^}]*\{/.test(expression)) return true;
  for (const run of expression.matchAll(scriptRuns)) {
    const seen = new Set<string>();
    for (const token of run[0].matchAll(scriptToken)) {
      if (seen.has(token[1])) return true;
      seen.add(token[1]);
    }
  }
  return false;
}

function preparePlainText(text: string): string {
  if (!numericPower.test(text)) return text;
  // A sentence-ending period is prose punctuation, while the parser correctly
  // keeps periods within a filename or decimal opaque. Split at that boundary
  // rather than changing its identifier/path rules.
  return text.split(/(\.(?=\s|$))/).map(part => annotationMathText(part).replace(/\$([^$]+)\$/g, (_whole, expression: string) => {
    if (!numericPower.test(expression) || hasRepeatedScript(expression)) return expression;
    // In TeX, x^12 means x^1 followed by 2; x_12 has the same ambiguity.
    // Brace both numeric scripts, including signs, so powers with an indexed
    // base also agree with what was typed.
    return `$${expression.replace(/([\^_])([+-]?\d+)/g, "$1{$2}")}$`;
  })).join("");
}

function prepareEmphasis(text: string): string {
  let result = "", cursor = 0;
  for (const match of text.matchAll(emphasis)) {
    const marker = match[1] !== undefined ? "**" : "*";
    result += preparePlainText(text.slice(cursor, match.index)) + marker + preparePlainText(match[1] ?? match[2]) + marker;
    cursor = match.index + match[0].length;
  }
  return result + preparePlainText(text.slice(cursor));
}

function prepareInlineText(text: string): string {
  // Complete algebra takes precedence over Markdown: the two multiplication
  // signs in 2*x^2*3 are operators, not an italic delimiter pair.
  const prepared = preparePlainText(text);
  let result = "", cursor = 0;
  for (const match of prepared.matchAll(/\$[^$]+\$/g)) {
    result += prepareEmphasis(prepared.slice(cursor, match.index)) + match[0];
    cursor = match.index + match[0].length;
  }
  return result + prepareEmphasis(prepared.slice(cursor));
}

function prepareText(text: string): string {
  if (!numericPower.test(text)) return text;
  return text.split(/(\r?\n)/).map(line =>
    line.length > MAX_BARE_POWER_LINE_LENGTH || !numericPower.test(line) ? line : prepareInlineText(line),
  ).join("");
}

export function barePowerMathText(value: unknown): string {
  const source = String(value ?? "");
  if (!numericPower.test(source)) return source;
  let result = "", cursor = 0;
  for (const match of source.matchAll(protectedSource)) {
    result += prepareText(source.slice(cursor, match.index)) + match[0];
    cursor = match.index + match[0].length;
  }
  return result + prepareText(source.slice(cursor));
}
