export type SearchPurpose = "exam_info" | "fact";

/** Only explicit official sources are enabled until live quality/safety review. */
export const EXAM_SEARCH_HOSTS = [
  "cambridgeinternational.org", "pearson.com", "aqa.org.uk", "ocr.org.uk",
  "pep.com.cn", "moe.gov.cn", "neea.edu.cn", "bjeea.cn", "zjzs.net",
  "shmeea.edu.cn", "eea.gd.gov.cn",
] as const;

/** Facts: official sources, plus encyclopedias and mainstream news (2026-10-17 user decision). Still an allowlist, never
 * the open web; exam questions keep the official-only list above. */
export const ENCYCLOPEDIA_SEARCH_HOSTS = ["wikipedia.org", "britannica.com", "baike.baidu.com"] as const;
export const NEWS_SEARCH_HOSTS = [
  "bbc.com", "bbc.co.uk", "reuters.com", "apnews.com", "theguardian.com", "nytimes.com", "ft.com", "economist.com", "npr.org", "scmp.com",
  "news.cn", "xinhuanet.com", "people.com.cn", "cctv.com", "chinadaily.com.cn", "thepaper.cn", "caixin.com",
] as const;
export const FACT_SEARCH_HOSTS = [
  ...EXAM_SEARCH_HOSTS, "nasa.gov", "noaa.gov", "who.int", "un.org",
  "worldbank.org", "ons.gov.uk", "gov.uk", "stats.gov.cn",
  ...ENCYCLOPEDIA_SEARCH_HOSTS, ...NEWS_SEARCH_HOSTS,
] as const;

/** Pages whose full text may be read (web_fetch): official sources only, never encyclopedias or news. */
export const FETCH_HOSTS: readonly string[] = FACT_SEARCH_HOSTS.filter(host =>
  !(ENCYCLOPEDIA_SEARCH_HOSTS as readonly string[]).includes(host) && !(NEWS_SEARCH_HOSTS as readonly string[]).includes(host));
export const hostIn = (hostname: string, hosts: readonly string[]) => hosts.some(allowed => hostname === allowed || hostname.endsWith(`.${allowed}`));

export function searchHostsFor(purpose: SearchPurpose): readonly string[] {
  return purpose === "exam_info" ? EXAM_SEARCH_HOSTS : FACT_SEARCH_HOSTS;
}

/** Never fetch result URLs. Links must still be safe before they reach students. */
export function safeSearchUrl(raw: unknown, purpose: SearchPurpose = "fact"): URL | null {
  if (typeof raw !== "string" || raw.length > 2_048 || /[\u0000-\u0020\u007f\\]/.test(raw)) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443")) return null;
    const host = url.hostname.toLowerCase();
    if (!searchHostsFor(purpose).some((allowed) => host === allowed || host.endsWith(`.${allowed}`))) return null;
    // Official redirectors can otherwise turn an allowed link into an arbitrary destination.
    const decodedPath = decodeURIComponent(url.pathname);
    if (/\/(?:redirect|out|away|go)(?:[/.]|$)/i.test(decodedPath)) return null;
    const redirectKeys = new Set(["url", "u", "target", "redirect", "redirect_uri", "redirect_url", "next", "continue", "dest", "destination", "return", "returnurl", "return_url"]);
    if (Array.from(url.searchParams.keys()).some((key) => redirectKeys.has(key.toLowerCase()))) return null;
    url.hash = "";
    return url;
  } catch {
    return null;
  }
}
