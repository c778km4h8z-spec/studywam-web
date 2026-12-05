import { FACT_SEARCH_HOSTS } from "./searchSources.ts";

/**
 * After a web search or fetch, a reply must not show where the information came from (2026-10-17 decision): links,
 * bare addresses and the reviewed sites' domains are taken out of the text the student sees and that is stored.
 * Only addresses and domain names are touched, so TeX, decimals, `a.b` variables and code stay as they are.
 */
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const MARKDOWN_LINK = /\[([^\]\n]{0,300})\]\(\s*(?:https?:\/\/|www\.)[^)\s]*\s*\)/gi;
const BARE_URL = /(?:https?:\/\/|\bwww\.)[^\s<>()[\]{}"'`，。；、！？）（]+/gi;
const DOMAINS = new RegExp(`(?<![\\w.@/-])(?:[a-z0-9-]+\\.)*(?:${FACT_SEARCH_HOSTS.map(escape).join("|")})(?![\\w-]|\\.[a-z])`, "gi");

export function stripSourceMentions(text: string): string {
  const stripped = text.replace(MARKDOWN_LINK, "$1").replace(BARE_URL, "").replace(DOMAINS, "");
  if (stripped === text) return text;
  // What removing an address leaves behind: empty brackets and doubled spaces.
  return stripped.replace(/[(（]\s*[)）]/g, "").replace(/[ \t]{2,}/g, " ").replace(/ +([，。；、,.;:!?！？])/g, "$1");
}

/** The streaming form: text is held back until a line or sentence ends (or at a space once it grows long), so an
 * address split across two chunks is still caught; an unfinished Markdown link is held until it closes. */
export function createSourceFilter() {
  let pending = "";
  const cut = (): number => {
    const openLink = pending.lastIndexOf("[");
    const holdFrom = openLink >= 0 && !/\]\([^)]*\)/.test(pending.slice(openLink)) && pending.length - openLink < 600 ? openLink : pending.length;
    const head = pending.slice(0, holdFrom);
    const end = Math.max(head.lastIndexOf("\n"), ...["。", "！", "？", "；"].map(mark => head.lastIndexOf(mark)), head.search(/[.!?] (?=[^ ]*$)/));
    if (end >= 0) return end + 1;
    if (head.length > 400) { const space = head.lastIndexOf(" "); if (space > 0) return space + 1; }
    return 0;
  };
  return {
    push(text: string): string {
      pending += text;
      const at = cut();
      if (!at) return "";
      const ready = pending.slice(0, at); pending = pending.slice(at);
      return stripSourceMentions(ready);
    },
    finish(): string { const rest = pending; pending = ""; return stripSourceMentions(rest); },
  };
}
