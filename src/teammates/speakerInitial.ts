// Chinese nicknames often share a prefix (xiao-Lin / xiao-Qiao / xiao-An), so the
// next character tells them apart. Matched by code point: this is name parsing,
// not displayed copy (xiao U+5C0F, da U+5927, lao U+8001, a U+963F).
const NAME_PREFIX_CODE_POINTS = new Set([0x5c0f, 0x5927, 0x8001, 0x963f]);

export function speakerInitial(name: string): string {
  const chars = Array.from(name.trim());
  return chars.length > 1 && NAME_PREFIX_CODE_POINTS.has(chars[0].codePointAt(0)!) ? chars[1] : chars[0] || "";
}
