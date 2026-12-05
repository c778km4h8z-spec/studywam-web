export function normalizeSearchText(value: unknown): string {
  return String(value ?? "").toLocaleLowerCase().replace(/\s+/g, "");
}

export function matchesSearchQuery(values: unknown, query: unknown): boolean {
  const needle = normalizeSearchText(query);
  if (!needle) return true;

  const candidates = Array.isArray(values) ? values : [values];
  return candidates.some((value) => normalizeSearchText(value).includes(needle));
}
