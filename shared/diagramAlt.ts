/** Keep descriptions in their original form; suppress tokens that cannot explain a failed drawing. */
export function meaningfulDiagramAlt(value: unknown): string {
  if (typeof value !== "string") return "";
  const compact = value.replace(/\s/g, "");
  if ([...compact].length < 4) return "";
  if (/^(?:x+|alt|diagram|image|placeholder|n\/?a|none|null|undefined|\u56fe|\u793a\u610f\u56fe)$/i.test(compact)) return "";
  // Multiword English descriptions carry meaning; bare ASCII tokens and symbols do not.
  if (/^[A-Za-z\s\p{P}\p{S}]+$/u.test(value) && !/[A-Za-z]+\s+[A-Za-z]{2,}/.test(value)) return "";
  return value;
}
