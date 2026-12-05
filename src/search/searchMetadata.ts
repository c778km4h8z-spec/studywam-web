import { storedSearchStatus, type SearchStatus, type StoredSearchStatus } from "../../shared/webSearch.ts";

/** Students never see sources (2026-10-17): a reply only keeps whether and how the web was searched. */
export type SearchMetadata = { searchStatus?: StoredSearchStatus };
export type SearchMessageMetadata = { searchStatus?: SearchStatus };
export type SearchUpdate = { status?: SearchStatus };

/** Rebuild the status at every network and local-history boundary; an old source list becomes "searched". */
export function answerSearchMetadata(value: { searchSources?: unknown; searchStatus?: unknown } | null | undefined): SearchMetadata {
  const status = storedSearchStatus(value);
  return status ? { searchStatus: status } : {};
}

/** Once a search in this turn found reviewed results, a later failed or empty search does not undo "searched". */
export function mergeSearchUpdate(previous: SearchMetadata, update: SearchUpdate): SearchMetadata {
  if (update.status === undefined || update.status === "searching" || previous.searchStatus === "searched") return previous;
  return { searchStatus: update.status };
}

/** Explicitly replace the status, and drop any source list an older message carried. */
export function withSearchMetadata<T>(message: T, metadata: SearchMetadata, searching = false): T & SearchMessageMetadata {
  const { searchSources: _sources, ...rest } = message as T & { searchSources?: unknown };
  return { ...rest, searchStatus: searching ? "searching" : metadata.searchStatus } as T & SearchMessageMetadata;
}
