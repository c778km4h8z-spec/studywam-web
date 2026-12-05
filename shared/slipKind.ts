/** Optional diagnosis category; never changes node verdict or learning progress. */
export const SLIP_KINDS = ["misconception", "trap", "careless", "almost", "omission"] as const;
export type SlipKind = typeof SLIP_KINDS[number];
export function normalizeSlipKind(value: unknown): SlipKind | undefined {
  return typeof value === "string" && (SLIP_KINDS as readonly string[]).includes(value) ? value as SlipKind : undefined;
}
