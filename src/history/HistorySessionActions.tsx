import { Loader2, NotebookPen, Pencil, Trash2 } from "lucide-react";
import type { ReactNode } from "react";
import { notebooksCopy } from "../copy/notebooks.ts";
import ActionMenu from "../ui/ActionMenu.tsx";
import type { ActionMenuItem } from "../ui/ActionMenu.tsx";

type Props = {
  /** 用于菜单标题和无障碍标签，不是可编辑值本身——重命名交给调用方的 InlineRename。 */
  title: string;
  linked: boolean;
  onRename: () => void;
  /** 不传就不渲染“加入错题本”这一项（比如这条会话已经没法再关联）。 */
  onAddToWrongBook?: () => void;
  addingToWrongBook?: boolean;
  onDelete: () => void;
  triggerAriaLabel: string;
  /** 由当前页面追加的操作，仍然复用同一个右上角菜单和关闭逻辑。 */
  renderExtraActions?: (close: () => void) => ReactNode;
};

/** 历史卡片与会话页共用通用 ActionMenu；卡片点击不会吞掉菜单操作。 */
export default function HistorySessionActions({
  title,
  linked,
  onRename,
  onAddToWrongBook,
  addingToWrongBook = false,
  onDelete,
  triggerAriaLabel,
  renderExtraActions,
}: Props) {
  const items: ActionMenuItem[] = [{
    id: "rename",
    label: notebooksCopy.actionMenu.rename,
    icon: <Pencil size={14} aria-hidden="true" />,
    onSelect: onRename,
  }];
  if (!linked && onAddToWrongBook) {
    items.push({
      id: "add-to-wrong-book",
      label: addingToWrongBook ? notebooksCopy.actionMenu.addingToWrongBook : notebooksCopy.actionMenu.addToWrongBook,
      icon: addingToWrongBook
        ? <Loader2 size={14} className="msc-spin" aria-hidden="true" />
        : <NotebookPen size={14} aria-hidden="true" />,
      disabled: addingToWrongBook,
      onSelect: onAddToWrongBook,
    });
  }
  items.push({
    id: "delete",
    label: notebooksCopy.actionMenu.delete,
    icon: <Trash2 size={14} aria-hidden="true" />,
    danger: true,
    onSelect: onDelete,
  });

  return (
    <ActionMenu
      title={title}
      menuAriaLabel={notebooksCopy.actionMenu.menuLabel(title)}
      triggerAriaLabel={triggerAriaLabel}
      triggerClassName="msc-history-menu-trigger"
      items={items}
      status={linked ? <><NotebookPen size={14} aria-hidden="true" /> {notebooksCopy.actionMenu.addedToWrongBook}</> : undefined}
    >
      {renderExtraActions}
    </ActionMenu>
  );
}
