import type { SearchPurpose } from "./searchSources.ts";

export const WEB_SEARCH_DAILY_LIMIT = 30;
export const WEB_SEARCH_RESULTS_MAX = 5;
export const WEB_SEARCH_TURN_MAX = 2;
export const WEB_SEARCH_QUERY_MAX_CHARS = 200;
export const WEB_SEARCH_TIMEOUT_MS = 4_000;

/** Server-side only: results are filtered by their URL, but students never see a source (2026-10-17 decision). */
export type SearchResult = { title: string; url: string; site: string; snippet: string; publishedAt?: string };
/** "searched": at least one result passed the reviewed-source filter. */
export type SearchStatus = "searching" | "searched" | "unavailable" | "limit_reached" | "no_results";
export type StoredSearchStatus = Exclude<SearchStatus, "searching">;
export type WebSearchInput = { query: string; purpose: SearchPurpose };
export type WebSearchResult =
  | { ok: true; results: SearchResult[] }
  | { ok: false; status: Exclude<SearchStatus, "searching" | "searched">; reason: string };

export function searchStatusFrom(value: unknown): SearchStatus | undefined {
  return ["searching", "searched", "unavailable", "limit_reached", "no_results"].includes(value as string) ? value as SearchStatus : undefined;
}

/** The status kept with a finished message. Older messages carried a list of sources: that list is dropped and the
 * message only shows that the web was searched. */
export function storedSearchStatus(raw: { searchSources?: unknown; searchStatus?: unknown } | null | undefined): StoredSearchStatus | undefined {
  // A source list means results did pass the filter, whatever a later search in the same turn reported.
  if (Array.isArray(raw?.searchSources) && raw!.searchSources.length) return "searched";
  const status = searchStatusFrom(raw?.searchStatus);
  return status && status !== "searching" ? status : undefined;
}

export function searchPublishedAtFrom(value: unknown): string | undefined {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}(?:T[\d:.+-]+Z?)?$/.test(value) || !Number.isFinite(Date.parse(value))) return undefined;
  return value;
}
