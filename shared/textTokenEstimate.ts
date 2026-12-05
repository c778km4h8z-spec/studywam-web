/**
 * A dependency-free, heuristic token estimator for **context-capacity
 * planning only** — deciding whether a piece of text can fit in one request,
 * or where to cut it if not.
 *
 * This must never be used for billing. Billing keeps its own, deliberately
 * conservative "characters ≈ tokens" ceiling in shared/tokenBilling.ts,
 * which over-estimates on purpose so a reservation never falls short of the
 * real settlement. Reusing that ceiling here would make the planner chunk
 * far more aggressively than necessary (English/LaTeX-heavy text would look
 * 3-4x larger than it really is), which is exactly the "英文/LaTeX 过早分块"
 * failure this module exists to avoid.
 *
 * This is still not a real tokenizer — there is no bundled BPE table for
 * DeepSeek's models in this project. The formula below is a rough, documented
 * approximation:
 *   - each CJK/Kana/Hangul code point is treated as ~1 token (roughly true
 *     for DeepSeek-family tokenizers, which give most common Han characters
 *     their own token);
 *   - whitespace is nearly free;
 *   - everything else (Latin letters, digits, punctuation, LaTeX markup) is
 *     charged at ~1 token per 3.6 characters, which is in the right
 *     ballpark for BPE tokenizers on English/markup-heavy text.
 * Treat the result as a planning estimate, not a guarantee.
 */

const CJK_PATTERN = /[぀-ヿ㐀-䶿一-鿿豈-﫿가-힣]/;
const WHITESPACE_PATTERN = /\s/;
const ASCII_TOKEN_CHARS_PER_TOKEN = 3.6;

/** Per-character fractional token cost, summed in a single left-to-right pass. */
function charTokenWeight(character: string): number {
  if (CJK_PATTERN.test(character)) return 1;
  if (WHITESPACE_PATTERN.test(character)) return 0;
  return 1 / ASCII_TOKEN_CHARS_PER_TOKEN;
}

/**
 * Cumulative estimated-token weight at every UTF-16 index of `text`, i.e.
 * `prefix[i]` is the estimated token cost of `text.slice(0, i)`.
 *
 * Built once per planning pass so a chunker can binary-search for "the
 * largest index whose estimated cost stays under this many tokens" without
 * re-scanning the whole string for every candidate boundary.
 *
 * Deliberately indexed by UTF-16 code unit (not code point) to line up with
 * the rest of the codebase's `start`/`end` offsets (see
 * src/explain/annotationModel.ts), which are explicit JS UTF-16 offsets. A
 * surrogate pair's low half repeats its high half's weight, which keeps the
 * prefix monotonic and never produces a token boundary strictly inside a
 * surrogate pair (a full pair's total weight is still ~1 token either way).
 */
export function buildTokenWeightPrefix(text: string): Float64Array {
  const source = String(text ?? "");
  const prefix = new Float64Array(source.length + 1);
  for (let index = 0; index < source.length; index += 1) {
    const code = source.charCodeAt(index);
    const isLowSurrogate = code >= 0xdc00 && code <= 0xdfff;
    const weight = isLowSurrogate
      ? prefix[index] - prefix[index - 1] // repeat the preceding high surrogate's weight
      : charTokenWeight(source[index]);
    prefix[index + 1] = prefix[index] + weight;
  }
  return prefix;
}

/** Estimated token count for the whole string. */
export function estimateTextTokens(value: unknown): number {
  const text = String(value ?? "");
  if (!text) return 0;
  const prefix = buildTokenWeightPrefix(text);
  return Math.max(1, Math.ceil(prefix[prefix.length - 1]));
}

/**
 * Largest UTF-16 index `i` (0 <= i <= prefix.length - 1) such that the
 * estimated token cost of `text.slice(0, i)` does not exceed `budgetTokens`.
 * Returns 0 if even a single character would exceed the budget (the caller
 * must still make forward progress — see contextPlanner's hard-cut fallback).
 */
export function largestIndexWithinTokenBudget(prefix: Float64Array, budgetTokens: number): number {
  if (budgetTokens <= 0) return 0;
  let low = 0;
  let high = prefix.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (prefix[mid] <= budgetTokens) low = mid;
    else high = mid - 1;
  }
  return low;
}
