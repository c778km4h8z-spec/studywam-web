import { ChevronDown } from "lucide-react";
import ActionMenu from "../ui/ActionMenu.tsx";
import Squiggle from "../ui/Squiggle.tsx";
import { shellCopy } from "../copy/shell.ts";

/** The "all subjects" entry; never a subject key. */
export const ALL_SUBJECTS_KEY = "__all__";

export type SubjectOption = { key: string; label: string };

/** The subject switch under the app header. Wide screens show every subject; phones show only the current one as a
 * chip that opens the list in a sheet, so the header stays one row. */
export default function SubjectRow({ options, activeKey, disabled, onSelect }: {
  options: readonly SubjectOption[];
  activeKey: string | null;
  disabled?: boolean;
  onSelect: (key: string) => void;
}) {
  const label = options.find((option) => option.key === activeKey)?.label ?? shellCopy.subjectMenu;
  return (
    <div className="msc-subject-row">
      {options.map((option) => (
        <button
          key={option.key}
          type="button"
          className={"msc-subject-pill" + (option.key === activeKey ? " active" : "")}
          disabled={disabled}
          onClick={() => onSelect(option.key)}
        >
          {option.label}{option.key === activeKey && <Squiggle width={42} />}
        </button>
      ))}
      <ActionMenu
        triggerClassName="msc-subject-chip"
        triggerAriaLabel={shellCopy.subjectTrigger(label)}
        menuAriaLabel={shellCopy.subjectMenu}
        title={shellCopy.subjectMenu}
        trigger={<><span>{label}</span><ChevronDown size={14} aria-hidden="true" /></>}
        items={options.map((option) => ({
          id: option.key,
          label: option.label,
          disabled: disabled || option.key === activeKey,
          onSelect: () => onSelect(option.key),
        }))}
      />
    </div>
  );
}
