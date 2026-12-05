interface ImageSource {
  imageIds?: string[];
  imageId?: string;
}

interface RedoEntry extends ImageSource {
  id?: string;
  historySessionId?: string;
  explainHistorySessionId?: string;
}

interface RedoHistory {
  id?: string;
  ownerId?: string | null;
  wrongBookEntryId?: string;
  messages?: ImageSource[];
}

function ids(source?: ImageSource): string[] {
  return source?.imageIds?.length ? source.imageIds : source?.imageId ? [source.imageId] : [];
}

/** History is already account-scoped. Recover only the original question, never later answer attachments. */
export function redoImageIds(entry: RedoEntry, history: readonly RedoHistory[], ownerId: string | null): string[] {
  const own = ids(entry);
  if (own.length) return own;
  const owned = history.filter(session => session.ownerId == null || session.ownerId === ownerId);
  const linkedId = entry.historySessionId || entry.explainHistorySessionId;
  const explicit = linkedId ? owned.find(session => session.id === linkedId) : undefined;
  const original = ids(explicit?.messages?.[0]);
  if (original.length) return original;
  for (const session of owned) {
    if (!entry.id || session.wrongBookEntryId !== entry.id) continue;
    const images = ids(session.messages?.[0]);
    if (images.length) return images;
  }
  return [];
}
