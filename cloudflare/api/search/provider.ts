import { WEB_SEARCH_RESULTS_MAX, type WebSearchInput } from "../../../shared/webSearch.ts";

/** A replacement provider must only supply snippets; it must never fetch page bodies. */
export type ProviderSearchResult = { title?: unknown; url?: unknown; snippet?: unknown; publishedAt?: unknown };
export type SearchProvider = {
  readonly name: string;
  search(input: WebSearchInput, context: { apiKey: string; signal: AbortSignal; fetchImpl: typeof fetch }): Promise<ProviderSearchResult[]>;
};

const MAX_RESPONSE_BYTES = 128_000;

async function readProviderBody(response: Response, signal: AbortSignal, maxBytes = MAX_RESPONSE_BYTES): Promise<unknown> {
  if (Number(response.headers.get("Content-Length")) > maxBytes || !response.body) throw new Error("search_provider_response_too_large");
  const reader = response.body.getReader();
  const abort = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) abort();
  const decoder = new TextDecoder();
  let bytes = 0;
  let body = "";
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > maxBytes) throw new Error("search_provider_response_too_large");
      body += decoder.decode(part.value, { stream: true });
    }
    body += decoder.decode();
    return JSON.parse(body) as unknown;
  } finally {
    signal.removeEventListener("abort", abort);
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export const braveSearchProvider: SearchProvider = {
  name: "brave",
  async search(input, { apiKey, signal, fetchImpl }) {
    const url = new URL("https://api.search.brave.com/res/v1/web/search");
    url.searchParams.set("q", input.query);
    url.searchParams.set("count", String(WEB_SEARCH_RESULTS_MAX));
    url.searchParams.set("safesearch", "strict");
    url.searchParams.set("extra_snippets", "false");
    url.searchParams.set("text_decorations", "false");
    url.searchParams.set("result_filter", "web");
    const response = await fetchImpl(url, {
      // workerd supports follow/manual only. Manual plus !ok below rejects
      // redirects without forwarding the subscription secret to another host.
      method: "GET", redirect: "manual", signal,
      headers: { Accept: "application/json", "X-Subscription-Token": apiKey },
    });
    if (!response.ok) throw new Error("search_provider_failed");
    // The service deadline stays active through reading and decoding this body.
    const body = await readProviderBody(response, signal);
    if (!body || typeof body !== "object") throw new Error("search_provider_invalid_response");
    const web = (body as Record<string, unknown>).web;
    if (web === undefined) return [];
    if (!web || typeof web !== "object" || !Array.isArray((web as Record<string, unknown>).results)) throw new Error("search_provider_invalid_response");
    return ((web as { results: unknown[] }).results).slice(0, 100).flatMap((raw) => {
      if (!raw || typeof raw !== "object") return [];
      const item = raw as Record<string, unknown>;
      return [{ title: item.title, url: item.url, snippet: item.description, publishedAt: item.page_age }];
    });
  },
};

/** DeepSeek's own search (2026-10-17 user decision: cheaper than Brave, better Chinese coverage). Docs:
 * https://api-docs.deepseek.com/guides/search/. Billed per successful request; `count` does not change the price, so it
 * over-fetches and lets the shared filter keep only the reviewed official sources (`site:` operators would not fit the
 * 128-character query limit). Only summaries are requested, never page bodies. */
const DEEPSEEK_SEARCH_QUERY_MAX = 128;
const DEEPSEEK_SEARCH_COUNT = 50;
const DEEPSEEK_MAX_RESPONSE_BYTES = 512_000;
export const deepseekSearchProvider: SearchProvider = {
  name: "deepseek",
  async search(input, { apiKey, signal, fetchImpl }) {
    const response = await fetchImpl("https://api.deepseek.com/v1/tools/search", {
      method: "POST", redirect: "manual", signal,
      headers: { Accept: "application/json", "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ query: Array.from(input.query).slice(0, DEEPSEEK_SEARCH_QUERY_MAX).join(""), count: DEEPSEEK_SEARCH_COUNT, need_content: false }),
    });
    if (!response.ok) throw new Error("search_provider_failed");
    const body = await readProviderBody(response, signal, DEEPSEEK_MAX_RESPONSE_BYTES);
    if (!body || typeof body !== "object" || !Array.isArray((body as Record<string, unknown>).results)) throw new Error("search_provider_invalid_response");
    return ((body as { results: unknown[] }).results).slice(0, 100).flatMap((raw) => {
      if (!raw || typeof raw !== "object") return [];
      const item = raw as Record<string, unknown>;
      // The long summary is the part meant for a model; the short snippet is for display.
      const summary = typeof item.summary === "string" && item.summary.trim() ? item.summary : item.snippet;
      return [{ title: item.title, url: item.url, snippet: summary, publishedAt: item.date }];
    });
  },
};

export const SEARCH_PROVIDERS = Object.freeze({ deepseek: deepseekSearchProvider, brave: braveSearchProvider });
/** No WEB_SEARCH_PROVIDER means DeepSeek; "brave" keeps the earlier provider available. Anything else is unavailable. */
export function searchProviderFor(value: unknown): SearchProvider | null {
  return value === undefined || value === "deepseek" ? deepseekSearchProvider : value === "brave" ? braveSearchProvider : null;
}
