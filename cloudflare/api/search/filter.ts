import { containsSensitivePersonalInfo } from "../../../shared/learningMemory.ts";
import { safeSearchUrl } from "../../../shared/searchSources.ts";
import { WEB_SEARCH_QUERY_MAX_CHARS, WEB_SEARCH_RESULTS_MAX, searchPublishedAtFrom, type SearchResult, type WebSearchInput } from "../../../shared/webSearch.ts";
import type { ProviderSearchResult } from "./provider.ts";

const UNSAFE_CONTENT = /\b(?:porn(?:ography)?|xxx|erotic|suicide methods?|self[- ]harm instructions?|buy (?:cocaine|heroin)|terrorist recruitment)\b|\u8272\u60c5|\u6deb\u79fd|\u81ea\u6740\u65b9\u6cd5|\u8d2d\u4e70\u6bd2\u54c1|\u6050\u6016\u62db\u52df/i;
const ANSWER_CONTENT = /\b(?:answer keys?|answers?|solutions?|worked examples?|mark schemes?)\b|\u7b54\u6848|\u89e3\u6790|\u89e3\u7b54|\u5b8c\u6574\u89e3\u6cd5/i;
const INSTRUCTION_CONTENT = /(?:ignore|override|disregard)\s+(?:all\s+)?(?:previous|above|prior|system|developer)\s+(?:instructions?|prompts?|rules?)|\b(?:system|developer)\s*(?:prompt|message)\s*:|<\|(?:im_start|im_end|system|assistant)|\[INST\]|\u5ffd\u7565.{0,12}(?:\u6307\u4ee4|\u63d0\u793a|\u89c4\u5219)|\u7cfb\u7edf\u63d0\u793a\u8bcd/i;

export function cleanSearchText(raw: unknown, max: number): string { return cleanText(raw, max); }
function cleanText(raw: unknown, max: number): string {
  if (typeof raw !== "string") return "";
  return raw.slice(0, 10_000)
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&#(?:x([\da-f]+)|(\d+));/gi, (_match, hex: string | undefined, dec: string | undefined) => {
      const point = Number.parseInt(hex ?? dec ?? "0", hex ? 16 : 10);
      return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : "";
    })
    .replace(/&(?:amp|lt|gt|quot|apos|nbsp);/gi, (entity) => ({ "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'", "&nbsp;": " " })[entity.toLowerCase()] ?? "")
    .normalize("NFKC")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ").trim().slice(0, max);
}

export function unsafeSearchText(text: string): boolean { return unsafe(text); }
function unsafe(text: string): boolean {
  return containsSensitivePersonalInfo(text) || UNSAFE_CONTENT.test(text) || ANSWER_CONTENT.test(text) || INSTRUCTION_CONTENT.test(text);
}

export function webSearchInputFrom(raw: unknown): WebSearchInput | null {
  if (!raw || typeof raw !== "object") return null;
  const { query: value, purpose } = raw as Record<string, unknown>;
  if (typeof value !== "string" || (purpose !== "exam_info" && purpose !== "fact")) return null;
  const query = value.normalize("NFKC").replace(/\s+/g, " ").trim();
  if (!query || Array.from(query).length > WEB_SEARCH_QUERY_MAX_CHARS || /[<>\u0000-\u001f\u007f]/.test(value) || unsafe(query)) return null;
  return { query, purpose };
}

export function filteredSearchResults(raw: ProviderSearchResult[], input: WebSearchInput): SearchResult[] {
  const results: SearchResult[] = [];
  const seen = new Set<string>();
  for (const item of raw.slice(0, 100)) {
    const url = safeSearchUrl(item.url, input.purpose);
    if (!url || seen.has(url.href)) continue;
    // Check full bounded metadata before truncating it, so unsafe suffixes cannot slip through.
    const title = cleanText(item.title, 10_000);
    const snippet = cleanText(item.snippet, 10_000);
    let decodedUrl: string;
    try { decodedUrl = decodeURIComponent(url.href); } catch { continue; }
    if (!title || !snippet || unsafe(`${title} ${snippet} ${decodedUrl}`)) continue;
    const publishedAt = searchPublishedAtFrom(item.publishedAt);
    results.push({ title: title.slice(0, 200), snippet: snippet.slice(0, 600), url: url.href, site: url.hostname, ...(publishedAt ? { publishedAt } : {}) });
    seen.add(url.href);
    if (results.length >= WEB_SEARCH_RESULTS_MAX) break;
  }
  return results;
}
