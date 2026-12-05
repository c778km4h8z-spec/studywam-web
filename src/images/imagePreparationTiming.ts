// Ephemeral numeric metadata only. Weak keys do not retain an image, and none
// of this data enters canonical history or the request sent to the model.
const prepared = new WeakMap<Blob, number>();
export function rememberImagePreparation(blob: Blob, durationMs: number) {
  if (Number.isFinite(durationMs) && durationMs >= 0) prepared.set(blob, durationMs);
}
export function takeImagePreparationDurations(
  images: Array<{ blob?: Blob; base64?: string }>, messages: unknown[],
): number[] {
  const sent = new Set<string>();
  for (const message of messages as any[]) for (const block of Array.isArray(message?.content) ? message.content : []) {
    if (block?.type === "image" && block.source?.type === "base64") sent.add(block.source.data);
  }
  const durations: number[] = [];
  for (const image of images) {
    if (!image.blob || !image.base64 || !sent.has(image.base64)) continue;
    const duration = prepared.get(image.blob);
    if (duration !== undefined) { durations.push(duration); prepared.delete(image.blob); }
  }
  return durations;
}
