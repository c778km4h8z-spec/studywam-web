import { Search, X } from "lucide-react";
import { uiCopy } from "./copy/ui.ts";

export default function SearchBox({
  id,
  label,
  value,
  onChange,
  onClear,
  placeholder,
  hint,
  resultText,
  variant = "default",
}: {
  id: string;
  label: string;
  value: string;
  onChange: (event: React.ChangeEvent<HTMLInputElement>) => void;
  onClear: () => void;
  placeholder?: string;
  hint?: string;
  resultText?: string;
  variant?: "default" | "underline";
}) {
  return (
    <div className={variant === "underline" ? "msc-notebook-search" : "msc-search-panel"}>
      <label className={variant === "underline" ? "msc-visually-hidden" : "msc-search-label"} htmlFor={id}>{label}</label>
      <div className={variant === "underline" ? "msc-shelf-search" : "msc-search-control"}>
        <Search size={17} aria-hidden="true" />
        <input
          id={id}
          type="search"
          value={value}
          onChange={onChange}
          placeholder={placeholder}
          autoComplete="off"
          enterKeyHint="search"
        />
        {value && (
          <button
            type="button"
            className="msc-search-clear"
            onClick={onClear}
            aria-label={uiCopy.clear(label)}
            title={uiCopy.clearSearch}
          >
            <X size={15} aria-hidden="true" />
          </button>
        )}
      </div>
      {hint && <p className="msc-meta msc-search-hint">{hint}</p>}
      {resultText && <p className="msc-meta msc-search-result">{resultText}</p>}
    </div>
  );
}
