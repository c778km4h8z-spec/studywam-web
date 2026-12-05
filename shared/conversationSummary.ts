export const HISTORY_BODY_CACHE_LIMIT = 50;

/** Small display metadata for history lists; never contains a transcript or attachment bytes. */
export function conversationHistorySummary(session: Record<string, any>): Record<string, unknown> {
  const keys = ["id", "ownerId", "subject", "historyType", "title", "createdAt", "updatedAt", "notebookId", "studyMode", "wrongBookEntryId", "hadImage"];
  const metadata = Object.fromEntries(keys.filter(key => session[key] !== undefined).map(key => [key, session[key]]));
  if (typeof session.problem === "string") metadata.problem = session.problem.slice(0, 256);
  return metadata;
}

/** R2 metadata has a small byte budget independent of the 4 MiB document budget. */
export function encodeConversationHistorySummary(session: Record<string, any>): string | undefined {
  const summary = conversationHistorySummary(session);
  delete summary.ownerId;
  for (const key of ["title", "problem"]) {
    if (typeof summary[key] === "string") summary[key] = Array.from(summary[key] as string).slice(0, 128).join("");
  }
  const bytes = () => new TextEncoder().encode(JSON.stringify(summary)).byteLength;
  for (const key of ["wrongBookEntryId", "notebookId", "studyMode", "subject", "createdAt", "updatedAt", "problem", "title", "historyType"]) {
    if (bytes() <= 1500) break;
    delete summary[key];
  }
  return bytes() <= 1500 ? JSON.stringify(summary) : undefined;
}
