/** Stable job-derived IDs make receiving the same result safe, even after reload. */
export function mergeGeneratedCards<T extends { id: string }>(
  existing: T[],
  generated: T[],
): T[] {
  const seen = new Set(existing.map((c) => c.id));
  return [
    ...generated.filter((c) => {
      if (seen.has(c.id)) return false;
      seen.add(c.id);
      return true;
    }),
    ...existing,
  ];
}
