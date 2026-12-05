import { Globe } from "lucide-react";
import { searchCopy as copy } from "../copy/search.ts";
import { useSearchAvailability, useSearchChoice } from "./searchPreference.ts";
import "./search.css";

/** label: the teammates page says who goes online ("Let teammates go online" / "Let the teacher go online"); the
 * choice and its storage are the same as on the solve, chat and explain pages. */
export default function SearchToggle({ label = copy.label }: { label?: string } = {}) {
  const available = useSearchAvailability();
  const [enabled, setEnabled] = useSearchChoice();
  if (!available) return null;
  const hint = enabled ? copy.onHint : copy.offHint;
  return <button type="button" role="switch" aria-checked={enabled}
    className={`msc-search-toggle${enabled ? " is-on" : ""}`}
    title={hint} aria-label={label} aria-description={hint}
    onClick={() => setEnabled(!enabled)}>
    <Globe size={14} aria-hidden="true" />
    <span className="msc-search-toggle-label">{label}</span>
  </button>;
}
