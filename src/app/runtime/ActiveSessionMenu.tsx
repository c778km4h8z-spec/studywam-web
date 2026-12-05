import type { Dispatch, ReactNode, SetStateAction } from "react";
import type { StoredHistorySession } from "../../history/runtimeTypes.ts";
import { normalizeHistoryTitle, fallbackHistoryTitle } from "../../history.ts";
import InlineRename from "../../ui/InlineRename.tsx";
import HistorySessionActions from "../../history/HistorySessionActions.tsx";
import type useHistoryActions from "../../history/useHistoryActions.ts";
import { shellCopy } from "../../copy/shell.ts";

type Props = {
  activeId: string;
  session: StoredHistorySession;
  isHistoryLinked: ReturnType<typeof useHistoryActions>["isHistoryLinked"];
  renamingSessionMenuId: string;
  setRenamingSessionMenuId: Dispatch<SetStateAction<string>>;
  handleRenameHistory: ReturnType<typeof useHistoryActions>["handleRenameHistory"];
  handleAddHistoryToWrongBook: ReturnType<typeof useHistoryActions>["handleAddHistoryToWrongBook"];
  addingHistoryId: string | null;
  handleDeleteHistory: ReturnType<typeof useHistoryActions>["handleDeleteHistory"];
  /** 当前页面追加进同一个「…」菜单的操作。做题页只通过它追加「旁支追问」（SolvePage 的 renderSideChatMenuAction）；做题页另有的 renderExtraActions 这里不接。 */
  pageActions?: (close: () => void) => ReactNode;
};

export default function ActiveSessionMenu({activeId,session,isHistoryLinked,renamingSessionMenuId,setRenamingSessionMenuId,handleRenameHistory,handleAddHistoryToWrongBook,addingHistoryId,handleDeleteHistory,pageActions}: Props) {
    const linked = isHistoryLinked(session);
    const title = normalizeHistoryTitle(session.title) || fallbackHistoryTitle(session.problem);
    if (renamingSessionMenuId === activeId) {
      return (
        <div className="msc-session-menu-rename">
          <InlineRename
            value={title}
            editing
            preventFocusScroll
            onRequestClose={() => setRenamingSessionMenuId("")}
            ariaLabel={shellCopy.historyName(title)}
            normalizeValue={normalizeHistoryTitle}
            onSave={(nextTitle) => handleRenameHistory(activeId, nextTitle)}
          />
        </div>
      );
    }
    return (
      <HistorySessionActions
        title={title}
        linked={linked}
        onRename={() => setRenamingSessionMenuId(activeId)}
        onAddToWrongBook={linked ? undefined : () => handleAddHistoryToWrongBook(session)}
        addingToWrongBook={addingHistoryId === activeId}
        onDelete={() => handleDeleteHistory(activeId)}
        triggerAriaLabel={shellCopy.moreActions(title)}
        renderExtraActions={pageActions}
      />
    );
}
