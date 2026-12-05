/** Resolve the pixel sizes supported by our typography contract without evaluating CSS as code. */
export function pixelFontSize(value: string, textScale: number): number | null {
  const resolved = value.trim().replaceAll('var(--text-scale)', String(textScale));
  const literal = resolved.match(/^(\d+(?:\.\d+)?)px$/);
  if (literal) return Number(literal[1]);
  const scaled = resolved.match(/^calc\(\s*(\d+(?:\.\d+)?)px\s*\*\s*(\d+(?:\.\d+)?)\s*\)$/);
  if (scaled) return Number(scaled[1]) * Number(scaled[2]);
  return null;
}

/** Keep balanced calc()/var() functions intact when finding the size in font shorthand. */
export function shorthandFontSize(value: string): string | null {
  const tokens: string[] = [];
  let token = '';
  let depth = 0;
  for (const char of value) {
    if (char === '(') depth += 1;
    if (char === ')') depth -= 1;
    if (depth === 0 && /[\s/]/.test(char)) {
      if (token) tokens.push(token);
      token = '';
    } else token += char;
  }
  if (token) tokens.push(token);
  return tokens.find(part => /^\d+(?:\.\d+)?px$|^calc\(/.test(part)) ?? null;
}

export function assertFontFloor(value: string, textScale: number, label: string): void {
  const size = pixelFontSize(value, textScale);
  if (size === null) throw new Error(`${label}: unsupported pixel font size ${value}`);
  if (size < 12) throw new Error(`${label}: ${size}px is below 12px`);
}
