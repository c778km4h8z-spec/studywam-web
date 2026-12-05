import { webSearchApiKey, webSearchEnabled } from "../../../shared/runtimeFlags.ts";
import { FETCH_HOSTS, hostIn, safeSearchUrl } from "../../../shared/searchSources.ts";
import { cleanSearchText, unsafeSearchText } from "./filter.ts";
import type { WebSearchQuotaStore } from "./service.ts";

/** web_fetch: the full text of one official page or PDF, through DeepSeek's Fetch API
 * (https://api-docs.deepseek.com/guides/search/). Billed per successful request; every attempt counts in the daily search quota, taken before the paid call. */
export const WEB_FETCH_TURN_MAX = 1;
export const WEB_FETCH_CONTENT_MAX = 12_000;
export const WEB_FETCH_TIMEOUT_MS = 8_000;
const WEB_FETCH_RESPONSE_MAX_BYTES = 2_000_000;

export type WebFetchResult = { ok: true; content: string } | { ok: false; status: "unavailable" | "limit_reached"; reason: string };

/** A page may be read only if it is https, on an official (not encyclopedia or news) host, and not a redirector. */
export function fetchableUrl(raw: unknown): URL | null {
  const url = safeSearchUrl(raw, "fact");
  return url && hostIn(url.hostname, FETCH_HOSTS) ? url : null;
}

/** Keeps the parts near the words the model asked about (a paper code such as 9709/03, a session, a topic). */
export function excerptAround(text: string, focus: string, max = WEB_FETCH_CONTENT_MAX): string {
  if (text.length <= max) return text;
  const terms = [...new Set(focus.toLowerCase().split(/[\s,，、;；]+/).filter(term => term.length >= 2))].slice(0, 6);
  const lower = text.toLowerCase(), windows: [number, number][] = [];
  const span = Math.floor(max / Math.max(1, Math.min(3, terms.length)) / 2);
  for (const term of terms) {
    const at = lower.indexOf(term);
    if (at >= 0) windows.push([Math.max(0, at - span), Math.min(text.length, at + span)]);
  }
  if (!windows.length) return text.slice(0, max);
  windows.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const [from, to] of windows) { const last = merged.at(-1); if (last && from <= last[1]) last[1] = Math.max(last[1], to); else merged.push([from, to]); }
  return merged.map(([from, to]) => text.slice(from, to)).join("\n…\n").slice(0, max);
}

/** Lines that look like instructions, answers or personal data are dropped; the rest is plain text. */
function cleanContent(raw: string): string {
  return raw.split(/\n+/).map(line => cleanSearchText(line, 4_000)).filter(line => line && !unsafeSearchText(line)).join("\n");
}

async function readBody(response: Response, signal: AbortSignal): Promise<unknown> {
  if (Number(response.headers.get("Content-Length")) > WEB_FETCH_RESPONSE_MAX_BYTES || !response.body) throw new Error("fetch_response_too_large");
  const reader = response.body.getReader(), decoder = new TextDecoder();
  const abort = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener("abort", abort, { once: true });
  let bytes = 0, body = "";
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > WEB_FETCH_RESPONSE_MAX_BYTES) throw new Error("fetch_response_too_large");
      body += decoder.decode(part.value, { stream: true });
    }
    return JSON.parse(body + decoder.decode()) as unknown;
  } finally { signal.removeEventListener("abort", abort); await reader.cancel().catch(() => undefined); reader.releaseLock(); }
}

export function createWebFetchService(options: {
  env: Record<string, unknown>; userId: string; access: { planKey: string; developer?: boolean };
  quota: WebSearchQuotaStore; fetchImpl?: typeof fetch; timeoutMs?: number;
}) {
  return {
    async fetch(url: URL, focus: string, parentSignal?: AbortSignal): Promise<WebFetchResult> {
      const unavailable = (reason: string): WebFetchResult => ({ ok: false, status: "unavailable", reason });
      const env = options.env;
      if (!webSearchEnabled(env)) return unavailable("disabled");
      // Reading pages goes through DeepSeek only; another search provider has no fetch here.
      if (env.WEB_SEARCH_PROVIDER !== undefined && env.WEB_SEARCH_PROVIDER !== "deepseek") return unavailable("provider_unavailable");
      if (!options.access.developer && !["plus", "pro", "max"].includes(options.access.planKey)) return unavailable("plan_required");
      if (!fetchableUrl(url.href)) return unavailable("url_not_allowed");
      // 先占每天的次数再去读：读页按次付费，超过上限后不能再白读一次（审计 A5）。
      try {
        if (!await options.quota.consume(options.userId)) return { ok: false, status: "limit_reached", reason: "daily_limit" };
      } catch { return unavailable("quota_unavailable"); }
      const controller = new AbortController();
      const abort = () => controller.abort();
      parentSignal?.addEventListener("abort", abort, { once: true });
      const timer = setTimeout(abort, Math.max(4_000, Math.min(options.timeoutMs ?? WEB_FETCH_TIMEOUT_MS, WEB_FETCH_TIMEOUT_MS)));
      try {
        const response = await (options.fetchImpl ?? fetch)("https://api.deepseek.com/v1/tools/fetch", {
          method: "POST", redirect: "manual", signal: controller.signal,
          headers: { Accept: "application/json", "Content-Type": "application/json", Authorization: `Bearer ${webSearchApiKey(env)}` },
          body: JSON.stringify({ url: url.href }),
        });
        // 402/403/404/429/5xx and redirects all mean: no page this time, the answer goes on.
        if (!response.ok) return unavailable("fetch_failed");
        const body = await readBody(response, controller.signal) as Record<string, unknown> | null;
        const content = cleanContent(typeof body?.content === "string" ? body.content : "");
        if (!content) return unavailable("fetch_failed");
        return { ok: true, content: excerptAround(content, focus) };
      } catch {
        return unavailable(parentSignal?.aborted ? "cancelled" : "fetch_failed");
      } finally { clearTimeout(timer); parentSignal?.removeEventListener("abort", abort); }
    },
  };
}
export type WebFetchService = ReturnType<typeof createWebFetchService>;
