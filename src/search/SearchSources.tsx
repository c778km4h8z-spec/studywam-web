import { searchCopy as copy } from "../copy/search.ts";
import { answerSearchMetadata } from "./searchMetadata.ts";
import { useReducedMotion } from "../ui/usePresence.ts";
import "./search.css";

/** What the web search did for this reply. Sources are never shown: a found result is only "Searched the web", a plain
 * label (no link, no address). Older messages that kept a source list show the same label. */
export default function SearchSources({ sources, status }: { sources?: unknown; status?: unknown }) {
  const reduced = useReducedMotion();
  const metadata = answerSearchMetadata({ searchSources: sources, searchStatus: status });
  const searched = metadata.searchStatus === "searched";
  const statusText = status === "searching" ? copy.searching : metadata.searchStatus === "unavailable" ? copy.unavailable
    : metadata.searchStatus === "limit_reached" ? copy.limitReached
      : metadata.searchStatus === "no_results" ? copy.noResults : "";
  if (!searched && !statusText) return null;
  return <div className={`msc-search-sources${reduced ? "" : " msc-search-enter"}`}>
    {status !== "searching" && searched ? <span className="msc-search-searched">{copy.searched}</span>
      : <p className="msc-search-hint" role="status">{statusText}</p>}
  </div>;
}
