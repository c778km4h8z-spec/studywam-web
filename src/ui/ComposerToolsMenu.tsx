import { Plus } from "lucide-react";
import type { ReactNode } from "react";
import ActionMenu from "./ActionMenu.tsx";
import { shellCopy } from "../copy/shell.ts";

/** Phones only (CSS hides it on wide screens): a "+" that opens the composer's switches (thinking, web) in a sheet
 * with their names, like the Claude app. The inline switches stay in the toolbar but show only while on. */
export default function ComposerToolsMenu({ children, leading }: { children: ReactNode; leading?: (close: () => void) => ReactNode }) {
  return (
    <ActionMenu
      triggerClassName="msc-composer-tools-trigger"
      triggerAriaLabel={shellCopy.composerTools}
      menuAriaLabel={shellCopy.composerTools}
      title={shellCopy.composerTools}
      trigger={<Plus size={18} aria-hidden="true" />}
      items={[]}
    >
      {(close) => <div className="msc-composer-tools-sheet">{leading?.(close)}{children}</div>}
    </ActionMenu>
  );
}
