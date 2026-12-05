import type { SupabaseClient } from "@supabase/supabase-js";
import { webSearchApiKey, webSearchEnabled } from "../../../shared/runtimeFlags.ts";
import { WEB_SEARCH_TIMEOUT_MS, type WebSearchResult } from "../../../shared/webSearch.ts";
import { filteredSearchResults, webSearchInputFrom } from "./filter.ts";
import { searchProviderFor, type SearchProvider } from "./provider.ts";

export type WebSearchQuotaStore = { consume(userId: string): Promise<boolean> };

/** Production requires a service-role client; neither date nor limit comes from callers. */
export function createSupabaseSearchQuotaStore(client: SupabaseClient): WebSearchQuotaStore {
  return {
    async consume(userId) {
      const { data, error } = await client.rpc("consume_web_search_quota", { p_user: userId });
      if (error || typeof data !== "boolean") throw new Error("web_search_quota_unavailable");
      return data;
    },
  };
}

export type WebSearchServiceOptions = {
  env: Record<string, unknown>;
  userId: string;
  access: { planKey: string; developer?: boolean };
  quota: WebSearchQuotaStore;
  provider?: SearchProvider;
  fetchImpl?: typeof fetch;
  /** Tests can shorten the deadline, never extend the production four-second maximum. */
  timeoutMs?: number;
};

export function createWebSearchService(options: WebSearchServiceOptions) {
  return {
    async search(raw: unknown, parentSignal?: AbortSignal): Promise<WebSearchResult> {
      const unavailable = (reason: string): WebSearchResult => ({ ok: false, status: "unavailable", reason });
      if (!webSearchEnabled(options.env)) return unavailable("disabled");
      if (!options.access.developer && !["plus", "pro", "max"].includes(options.access.planKey)) return unavailable("plan_required");
      const apiKey = webSearchApiKey(options.env);
      if (!apiKey) return unavailable("not_configured");
      const provider = options.provider ?? searchProviderFor(options.env.WEB_SEARCH_PROVIDER);
      if (!provider) return unavailable("provider_unavailable");
      const input = webSearchInputFrom(raw);
      if (!input || !options.userId.trim()) return unavailable("invalid_input");
      if (parentSignal?.aborted) return unavailable("cancelled");
      const controller = new AbortController();
      const requestedTimeout = options.timeoutMs ?? WEB_SEARCH_TIMEOUT_MS;
      const timeoutMs = Number.isFinite(requestedTimeout) && requestedTimeout > 0 ? Math.min(requestedTimeout, WEB_SEARCH_TIMEOUT_MS) : WEB_SEARCH_TIMEOUT_MS;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let cancel: (() => void) | undefined;
      const cancelled = new Promise<WebSearchResult>((resolve) => {
        cancel = () => { controller.abort(); resolve(unavailable("cancelled")); };
        parentSignal?.addEventListener("abort", cancel, { once: true });
      });
      const abortReason = () => parentSignal?.aborted ? "cancelled" : "timeout";
      const timeout = new Promise<WebSearchResult>((resolve) => {
        timer = setTimeout(() => { controller.abort(); resolve(unavailable("timeout")); }, timeoutMs);
      });
      const operation = (async (): Promise<WebSearchResult> => {
        try {
          const allowed = await options.quota.consume(options.userId);
          if (controller.signal.aborted) return unavailable(abortReason());
          if (!allowed) return { ok: false, status: "limit_reached", reason: "daily_limit" };
          const rawResults = await provider.search(input, { apiKey, signal: controller.signal, fetchImpl: options.fetchImpl ?? fetch });
          if (controller.signal.aborted) return unavailable(abortReason());
          const results = filteredSearchResults(rawResults, input);
          return results.length ? { ok: true, results } : { ok: false, status: "no_results", reason: "no_reliable_sources" };
        } catch {
          return unavailable(controller.signal.aborted ? abortReason() : "search_failed");
        }
      })();
      try { return await Promise.race([operation, timeout, cancelled]); }
      finally { clearTimeout(timer); if (cancel) parentSignal?.removeEventListener("abort", cancel); }
    },
  };
}

export type WebSearchService = ReturnType<typeof createWebSearchService>;
